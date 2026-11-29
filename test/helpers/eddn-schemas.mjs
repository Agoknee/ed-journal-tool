import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv-draft-04';
import addFormats from 'ajv-formats';

/**
 * Checks EDDN messages against EDDN's own JSON schemas, copied into test/fixtures/eddn-schemas
 * (from EDCD/EDDN: master, and develop for scanorganic, which isn't on master yet; see
 * docs/data-networks.md). Update the copies when EDDN changes a schema EDJT sends.
 */
const schemaDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'eddn-schemas');

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validators = new Map();
for (const fileName of readdirSync(schemaDirectory).filter((name) => name.endsWith('.json'))) {
  // Some of EDDN's files start with a byte order mark.
  const schema = JSON.parse(readFileSync(path.join(schemaDirectory, fileName), 'utf8').replace(/^﻿/, ''));
  // "journal-v1.0.json" -> "https://eddn.edcd.io/schemas/journal/1"
  const [, name, major] = /^(.+)-v(\d+)\.\d+\.json$/.exec(fileName);
  validators.set(`https://eddn.edcd.io/schemas/${name}/${major}`, ajv.compile(schema));
}

/**
 * The schema errors for an EDDN envelope ($schemaRef, header, message), as readable lines; [] when
 * it's valid. "/test" on the $schemaRef is ignored (the same schema).
 */
export function eddnSchemaErrors(envelope) {
  const schemaRef = String(envelope.$schemaRef ?? '').replace(/\/test$/, '');
  const validate = validators.get(schemaRef);
  if (!validate) return [`no schema for ${envelope.$schemaRef}`];
  const isValid = validate({ ...envelope, $schemaRef: schemaRef });
  return isValid ? [] : validate.errors.map((error) => `${schemaRef} ${error.instancePath || '/'} ${error.message}${error.params ? ` ${JSON.stringify(error.params)}` : ''}`);
}
