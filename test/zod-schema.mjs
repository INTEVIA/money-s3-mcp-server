// zod 4 schema internals for the test walkers (#66): `_zod.def.type` names the
// kind (object, array, optional, pipe, …), a list keeps its element in
// `def.element`, a pipe its validating schema in `def.in` (`def.out` of a
// z.preprocess()).

const INNER = new Set(["optional", "nullable", "default", "prefault", "readonly", "catch", "nonoptional"]);

/** The kind of a schema (`object`, `array`, `string`, …), undefined for a non-schema. */
export const kindOf = (schema) => schema?._zod?.def?.type;

/** The schema a pipe validates with. */
export function pipeTarget(schema) {
  const def = schema._zod.def;
  return def.in?._zod?.def?.type === "transform" ? def.out : def.in;
}

/** Through optional / nullable / default / … wrappers, pipes and lazy schemas. */
export function unwrap(schema) {
  let s = schema;
  for (;;) {
    const def = s?._zod?.def;
    if (!def) return s;
    if (INNER.has(def.type)) s = def.innerType;
    else if (def.type === "pipe") s = pipeTarget(s);
    else if (def.type === "lazy") s = def.getter();
    else return s;
  }
}

/** Is it a wrapper with one inner schema? */
export const isInnerWrapper = (schema) => INNER.has(kindOf(schema));

/** The own maximum length of a string / list (undefined without one). */
export function maxLengthOf(schema) {
  const max = (schema._zod.def.checks ?? []).map((c) => c._zod.def).filter((c) => c.check === "max_length").map((c) => c.maximum);
  return max.length > 0 ? Math.min(...max) : undefined;
}
