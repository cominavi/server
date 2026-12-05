/**
 * Validation layer for event layer files (cominavi/cominavi#77).
 *
 * Used by the test suite, which the deploy workflow runs before every
 * production deploy. The Worker never imports this module: `ajv` is a
 * devDependency, and the served files are checked before they ship.
 *
 * `./schema/*.v1.schema.json` are verbatim copies of
 * `Tools/MapData/schema/` in cominavi/ios, the owner of the contract
 * (`docs/design/map-vector.md`). Update them only by copying from there.
 */
import Ajv2020, { type ErrorObject } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import commonSchema from "./schema/common.v1.schema.json";
import eventLayerSchema from "./schema/event-layer.v1.schema.json";

export interface EventLayerValidationResult {
  valid: boolean;
  errors: string[];
}

let compiled: ReturnType<Ajv2020["compile"]> | undefined;

function schemaValidator() {
  if (compiled === undefined) {
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    ajv.addSchema(commonSchema);
    compiled = ajv.compile(eventLayerSchema);
  }
  return compiled;
}

/**
 * Checks one event layer document against the v1 schema, and the rules the
 * schema cannot express: every feature has a `source` and a `checkedOn` date
 * (stated again here so the failure names the feature), and feature ids are
 * unique in the file.
 */
export function validateEventLayer(
  document: unknown,
): EventLayerValidationResult {
  const validate = schemaValidator();
  const errors: string[] = [];
  if (!validate(document)) {
    errors.push(...(validate.errors ?? []).map(formatSchemaError));
  }

  const features = (document as { features?: unknown })?.features;
  if (Array.isArray(features)) {
    const seen = new Set<string>();
    features.forEach((feature, index) => {
      const properties = (feature as { properties?: Record<string, unknown> })
        ?.properties;
      const id =
        typeof properties?.id === "string" ? properties.id : `#${index}`;
      if (properties?.source === undefined) {
        errors.push(`feature ${id}: no source`);
      }
      if (properties?.checkedOn === undefined) {
        errors.push(`feature ${id}: no checkedOn date`);
      }
      if (typeof properties?.id === "string") {
        if (seen.has(properties.id)) {
          errors.push(`feature ${id}: duplicate id`);
        }
        seen.add(properties.id);
      }
    });
  }

  return { valid: errors.length === 0, errors };
}

function formatSchemaError(error: ErrorObject): string {
  return `${error.instancePath || "/"} ${error.message ?? error.keyword}`;
}
