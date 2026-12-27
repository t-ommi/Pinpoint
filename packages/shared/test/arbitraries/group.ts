// fast-check generators for Group objects, shared by the Group parser and printer tests
// (Property 5).
//
// Every generated Group is valid: 1 to 20 items, each with a valid Anchor and either a valid Area
// or `null`. Areas come from the Area generators, so they follow the same 4-decimal rule.
import * as fc from "fast-check";
import type { GroupItemV1, GroupV1 } from "../../src/index";
import { anchorArb } from "./anchor";
import { areaArb } from "./area";

/** Largest number of items the Group generators produce. The format itself has no limit. */
export const MAX_GENERATED_GROUP_ITEMS = 20;

/** Group_Items with an Area about two times in three, and `area: null` otherwise. */
export const groupItemArb: fc.Arbitrary<GroupItemV1> = fc.record({
  anchor: anchorArb,
  area: fc.oneof({ weight: 1, arbitrary: fc.constant(null) }, { weight: 2, arbitrary: areaArb }),
});

/** Valid Groups with 1 to 20 items, with 1 and 20 generated often. */
export const groupArb: fc.Arbitrary<GroupV1> = fc
  .oneof(
    fc.constant(1),
    fc.constant(MAX_GENERATED_GROUP_ITEMS),
    fc.integer({ min: 1, max: MAX_GENERATED_GROUP_ITEMS }),
  )
  .chain((length) => fc.array(groupItemArb, { minLength: length, maxLength: length }))
  .map((items): GroupV1 => ({ version: 1, items }));
