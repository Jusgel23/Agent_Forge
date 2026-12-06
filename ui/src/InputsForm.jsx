// "Run settings": a small form built from the agent's inputs JSON Schema (Pydantic
// model_json_schema()). Handles text, numbers, booleans and enums (inline, via $ref to
// $defs, or inside anyOf).

const resolve = (schema, prop) => {
  if (prop?.$ref) {
    const name = prop.$ref.split("/").pop();
    return { ...(schema.$defs?.[name] ?? schema.definitions?.[name] ?? {}), ...prop, $ref: undefined };
  }
  return prop ?? {};
};

// The field's effective shape: { type, enum } after following $ref and anyOf (null dropped).
function shapeOf(schema, raw) {
  let prop = resolve(schema, raw);
  if (prop.anyOf || prop.oneOf) {
    const options = (prop.anyOf ?? prop.oneOf).map((o) => resolve(schema, o)).filter((o) => o.type !== "null");
    const merged = options.find((o) => o.enum) ?? options[0] ?? {};
    prop = { ...merged, ...prop, anyOf: undefined, oneOf: undefined };
  }
  return { ...prop, type: prop.enum ? "enum" : prop.type ?? "string" };
}

export function inputFields(schema) {
  if (!schema?.properties) return [];
  return Object.entries(schema.properties).map(([name, raw]) => {
    const shape = shapeOf(schema, raw);
    return {
      name,
      title: shape.title ?? name.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
      description: shape.description,
      type: shape.type,
      options: shape.enum,
      defaultValue: shape.default,
    };
  });
}

export function defaultInputs(schema) {
  return Object.fromEntries(inputFields(schema).map((f) => [f.name, f.defaultValue ?? (f.type === "boolean" ? false : "")]));
}

// Values to send: numbers as numbers, empty text left out so the agent's default applies.
export function cleanInputs(schema, values) {
  const out = {};
  for (const f of inputFields(schema)) {
    const v = values[f.name];
    if (v === "" || v == null) continue;
    out[f.name] = f.type === "integer" ? parseInt(v, 10) : f.type === "number" ? Number(v) : v;
  }
  return out;
}

// "Round Label = R 3, Holes = 9"
export function describeInputs(schema, inputs) {
  if (!inputs || !Object.keys(inputs).length) return "";
  const titles = Object.fromEntries(inputFields(schema).map((f) => [f.name, f.title]));
  return Object.entries(inputs).map(([k, v]) => `${titles[k] ?? k} = ${typeof v === "boolean" ? (v ? "yes" : "no") : v}`).join(", ");
}

export default function InputsForm({ schema, values, onChange, disabled }) {
  const fields = inputFields(schema);
  if (!fields.length) return null;
  const set = (name, value) => onChange({ ...values, [name]: value });
  return (
    <fieldset className="inputs-form" disabled={disabled}>
      <legend>Run settings</legend>
      <div className="inputs-grid">
        {fields.map((f) => (
          <label key={f.name} className={`input-field ${f.type === "boolean" ? "check" : ""}`} title={f.description}>
            <span className="input-label">{f.title}</span>
            {f.type === "enum" ? (
              <select value={values[f.name] ?? ""} onChange={(e) => set(f.name, e.target.value)}>
                {f.defaultValue == null && <option value="">(default)</option>}
                {f.options.map((o) => <option key={String(o)} value={o}>{String(o)}</option>)}
              </select>
            ) : f.type === "boolean" ? (
              <input type="checkbox" checked={!!values[f.name]} onChange={(e) => set(f.name, e.target.checked)} />
            ) : (
              <input type={f.type === "integer" || f.type === "number" ? "number" : "text"} step={f.type === "integer" ? 1 : "any"}
                     value={values[f.name] ?? ""} placeholder={f.defaultValue != null ? String(f.defaultValue) : ""}
                     onChange={(e) => set(f.name, e.target.value)} />
            )}
            {f.description && <span className="input-hint">{f.description}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
