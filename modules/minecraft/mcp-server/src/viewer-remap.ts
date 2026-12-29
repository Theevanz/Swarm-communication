import mcDataLoader from "minecraft-data";
import prismarineBlock from "prismarine-block";

/**
 * Stand-in mappings for blocks introduced in 1.21.5 / 1.21.6 that do not exist
 * in prismarine-viewer's 1.21.4 texture atlas and blockStates table.
 */
const BLOCK_STAND_INS_1214: Record<string, string> = {
  bush: "short_grass",
  short_dry_grass: "short_grass",
  tall_dry_grass: "short_grass",
  wildflowers: "pink_petals",
  cactus_flower: "pink_petals",
  leaf_litter: "oak_leaves",
  firefly_bush: "sweet_berry_bush",
  dried_ghast: "bone_block",
  test_block: "structure_block",
  test_instance_block: "structure_block",
};

interface CachedRemapper {
  fromVersion: string;
  toVersion: string;
  table: Uint32Array;
  fallbackState: number;
}

const remapperCache = new Map<string, CachedRemapper>();

function parseVersionParts(version: string): [number, number, number] {
  const parts = version.split(".").map((p) => Number.parseInt(p, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

function compareVersions(a: string, b: string): number {
  const [a0, a1, a2] = parseVersionParts(a);
  const [b0, b1, b2] = parseVersionParts(b);
  if (a0 !== b0) return a0 - b0;
  if (a1 !== b1) return a1 - b1;
  return a2 - b2;
}

/**
 * Resolves the closest prismarine-viewer supported version for a given
 * Minecraft server version and indicates whether block-state remapping is needed.
 */
export function resolveRenderVersion(
  mcVersion: string,
  supportedVersions: readonly string[]
): { renderVersion: string; needsRemap: boolean } {
  if (supportedVersions.includes(mcVersion)) {
    return { renderVersion: mcVersion, needsRemap: false };
  }

  const [major, minor] = parseVersionParts(mcVersion);
  const sameFamily = supportedVersions
    .filter((v) => {
      const [vmaj, vmin] = parseVersionParts(v);
      return vmaj === major && vmin === minor;
    })
    .sort(compareVersions);

  if (sameFamily.length > 0) {
    // Prefer the highest supported patch version <= target; otherwise highest in family.
    const leq = sameFamily.filter((v) => compareVersions(v, mcVersion) <= 0);
    const chosen = leq.length > 0 ? leq[leq.length - 1] : sameFamily[sameFamily.length - 1];
    return { renderVersion: chosen, needsRemap: true };
  }

  const sortedAll = [...supportedVersions].sort(compareVersions);
  const fallback = sortedAll[sortedAll.length - 1] ?? "1.21.4";
  return { renderVersion: fallback, needsRemap: mcVersion !== fallback };
}

/**
 * Builds (and caches) a dense Uint32Array lookup table mapping every block
 * stateId from `fromVersion` to the matching stateId in `toVersion`.
 */
export function buildStateIdRemapper(fromVersion: string, toVersion: string): CachedRemapper {
  const cacheKey = `${fromVersion}->${toVersion}`;
  const existing = remapperCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const fromData = mcDataLoader(fromVersion);
  const toData = mcDataLoader(toVersion);
  if (!fromData || !toData) {
    throw new Error(`Unable to load minecraft-data for remap ${fromVersion} -> ${toVersion}`);
  }

  const FromBlock = prismarineBlock(fromVersion);
  const ToBlock = prismarineBlock(toVersion);

  const stoneState = toData.blocksByName.stone?.defaultState ?? 1;
  const airState = toData.blocksByName.air?.defaultState ?? 0;

  let maxStateId = 0;
  for (const block of fromData.blocksArray) {
    const blockMax = block.maxStateId ?? block.defaultState;
    if (blockMax > maxStateId) {
      maxStateId = blockMax;
    }
  }

  const table = new Uint32Array(maxStateId + 1);
  table.fill(stoneState);

  for (const fromBlock of fromData.blocksArray) {
    const minId = fromBlock.minStateId ?? fromBlock.defaultState;
    const maxId = fromBlock.maxStateId ?? fromBlock.defaultState;

    const standInName = BLOCK_STAND_INS_1214[fromBlock.name];
    const targetBlock =
      toData.blocksByName[fromBlock.name] ??
      (standInName ? toData.blocksByName[standInName] : undefined);

    if (!targetBlock) {
      const fallback = fromBlock.boundingBox === "empty" ? airState : stoneState;
      for (let stateId = minId; stateId <= maxId; stateId++) {
        table[stateId] = fallback;
      }
      continue;
    }

    const isExactNameMatch = targetBlock.name === fromBlock.name;
    const defaultTargetState = targetBlock.defaultState;

    for (let stateId = minId; stateId <= maxId; stateId++) {
      if (!isExactNameMatch) {
        table[stateId] = defaultTargetState;
        continue;
      }

      if (minId === maxId && targetBlock.minStateId === targetBlock.maxStateId) {
        table[stateId] = defaultTargetState;
        continue;
      }

      try {
        const srcInst = FromBlock.fromStateId(stateId, 0);
        const props = srcInst.getProperties();
        const mapped = ToBlock.fromProperties(
          targetBlock.id,
          props as Record<string, string | number>,
          0
        );
        table[stateId] = mapped.stateId;
      } catch {
        // Fallback when a block property value changed or was added between versions.
        table[stateId] = defaultTargetState;
      }
    }
  }

  // Ensure air (stateId 0) always maps to target air.
  table[0] = airState;

  const remapper: CachedRemapper = {
    fromVersion,
    toVersion,
    table,
    fallbackState: stoneState,
  };
  remapperCache.set(cacheKey, remapper);
  return remapper;
}

/**
 * Remaps a single block stateId from `fromVersion` to `toVersion`.
 */
export function remapStateId(stateId: number, fromVersion: string, toVersion: string): number {
  if (fromVersion === toVersion) return stateId;
  const { table, fallbackState } = buildStateIdRemapper(fromVersion, toVersion);
  if (stateId < 0 || stateId >= table.length) return fallbackState;
  return table[stateId];
}

interface SerializedBitArray {
  data: number[];
  capacity: number;
  bitsPerValue: number;
  valuesPerLong: number;
  valueMask: number;
}

function getBitArrayValue(bits: SerializedBitArray, index: number): number {
  const startLongIndex = Math.floor(index / bits.valuesPerLong);
  const indexInLong = (index - startLongIndex * bits.valuesPerLong) * bits.bitsPerValue;
  if (indexInLong >= 32) {
    const startLong = bits.data[startLongIndex * 2 + 1] >>> 0;
    return (startLong >>> (indexInLong - 32)) & bits.valueMask;
  }
  const startLong = bits.data[startLongIndex * 2] >>> 0;
  const value = (startLong >>> indexInLong) & bits.valueMask;
  const endBitOffset = indexInLong + bits.bitsPerValue;
  if (endBitOffset > 32) {
    const highLong = bits.data[startLongIndex * 2 + 1] >>> 0;
    const remainingBits = endBitOffset - 32;
    const highMask = (1 << remainingBits) - 1;
    const highVal = highLong & highMask;
    return (value | (highVal << (bits.bitsPerValue - remainingBits))) & bits.valueMask;
  }
  return value;
}

function setBitArrayValue(bits: SerializedBitArray, index: number, value: number): void {
  const startLongIndex = Math.floor(index / bits.valuesPerLong);
  const indexInLong = (index - startLongIndex * bits.valuesPerLong) * bits.bitsPerValue;
  const maskedValue = value & bits.valueMask;
  if (indexInLong >= 32) {
    const shift = indexInLong - 32;
    const wordIdx = startLongIndex * 2 + 1;
    const cleared = (bits.data[wordIdx] >>> 0) & ~((bits.valueMask << shift) >>> 0);
    bits.data[wordIdx] = (cleared | ((maskedValue << shift) >>> 0)) >>> 0;
    return;
  }
  const lowWordIdx = startLongIndex * 2;
  const clearedLow = (bits.data[lowWordIdx] >>> 0) & ~((bits.valueMask << indexInLong) >>> 0);
  bits.data[lowWordIdx] = (clearedLow | ((maskedValue << indexInLong) >>> 0)) >>> 0;
  const endBitOffset = indexInLong + bits.bitsPerValue;
  if (endBitOffset > 32) {
    const highWordIdx = startLongIndex * 2 + 1;
    const bitsInLow = 32 - indexInLong;
    const remainingBits = endBitOffset - 32;
    const highMask = (1 << remainingBits) - 1;
    const clearedHigh = (bits.data[highWordIdx] >>> 0) & ~highMask;
    bits.data[highWordIdx] = (clearedHigh | ((maskedValue >>> bitsInLow) & highMask)) >>> 0;
  }
}

/**
 * Remaps all block stateIds inside a serialized `prismarine-chunk` `toJson()`
 * payload from `fromVersion` to `toVersion`, preserving section/light/biome layout.
 */
export function remapChunkJson(
  chunkJson: string,
  fromVersion: string,
  toVersion: string
): string {
  if (fromVersion === toVersion) return chunkJson;
  const { table, fallbackState } = buildStateIdRemapper(fromVersion, toVersion);
  const remap = (id: number): number =>
    id >= 0 && id < table.length ? table[id] : fallbackState;

  const parsed = JSON.parse(chunkJson) as {
    sections?: Array<string | null>;
    [key: string]: unknown;
  };

  if (!Array.isArray(parsed.sections)) {
    return chunkJson;
  }

  for (let i = 0; i < parsed.sections.length; i++) {
    const rawSection = parsed.sections[i];
    if (!rawSection) continue;

    const section = JSON.parse(rawSection) as {
      noSizePrefix?: boolean;
      data?: string;
      [key: string]: unknown;
    };

    if (typeof section.data === "string") {
      const container = JSON.parse(section.data) as {
        type?: "single" | "indirect" | "direct";
        value?: number;
        palette?: number[];
        data?: string;
        [key: string]: unknown;
      };

      if (container.type === "single" && typeof container.value === "number") {
        container.value = remap(container.value);
      } else if (container.type === "indirect" && Array.isArray(container.palette)) {
        for (let p = 0; p < container.palette.length; p++) {
          container.palette[p] = remap(container.palette[p]);
        }
      } else if (container.type === "direct" && typeof container.data === "string") {
        const bits = JSON.parse(container.data) as SerializedBitArray;
        if (
          Array.isArray(bits.data) &&
          typeof bits.capacity === "number" &&
          typeof bits.bitsPerValue === "number" &&
          typeof bits.valuesPerLong === "number" &&
          typeof bits.valueMask === "number"
        ) {
          // Convert direct -> indirect because prismarine-chunk's DirectPaletteContainer.fromJson
          // ignores `options.data` when deserializing in the browser worker.
          const palette: number[] = [];
          const paletteIndexByState = new Map<number, number>();
          const indices = new Uint32Array(bits.capacity);

          for (let idx = 0; idx < bits.capacity; idx++) {
            const remapped = remap(getBitArrayValue(bits, idx));
            let pIdx = paletteIndexByState.get(remapped);
            if (pIdx === undefined) {
              pIdx = palette.length;
              palette.push(remapped);
              paletteIndexByState.set(remapped, pIdx);
            }
            indices[idx] = pIdx;
          }

          if (palette.length === 1) {
            section.data = JSON.stringify({
              type: "single",
              value: palette[0],
              bitsPerValue: 4,
              capacity: bits.capacity,
              maxBits: 8,
              maxBitsPerBlock: 15,
            });
          } else {
            const neededBits = Math.max(
              4,
              Math.ceil(Math.log2(Math.max(2, palette.length)))
            );
            const valuesPerLong = Math.floor(64 / neededBits);
            const bufferSize = Math.ceil(bits.capacity / valuesPerLong) * 2;
            const packed: SerializedBitArray = {
              data: new Array<number>(bufferSize).fill(0),
              capacity: bits.capacity,
              bitsPerValue: neededBits,
              valuesPerLong,
              valueMask: (1 << neededBits) - 1,
            };
            for (let idx = 0; idx < bits.capacity; idx++) {
              setBitArrayValue(packed, idx, indices[idx]);
            }
            section.data = JSON.stringify({
              type: "indirect",
              palette,
              maxBits: Math.max(8, neededBits),
              maxBitsPerBlock: 15,
              data: JSON.stringify(packed),
            });
          }
          section.noSizePrefix = false;
          parsed.sections[i] = JSON.stringify(section);
          continue;
        }
      }

      section.noSizePrefix = false;
      section.data = JSON.stringify(container);
    }

    parsed.sections[i] = JSON.stringify(section);
  }

  return JSON.stringify(parsed);
}
