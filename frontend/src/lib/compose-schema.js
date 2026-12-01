import schema from '../schemas/compose-spec.json';
import version from '../schemas/compose-spec.version.json';

// The schema is bundled with the lazy Compose editor chunk. URI is an identity,
// never a network dependency, including when a document names a remote schema.
export const composeSchemaVersion = version;
export function composeYamlOptions() {
  return {
    enableSchemaRequest: false,
    hover: true,
    completion: true,
    validate: true,
    format: { enable: true },
    schemas: [{ uri: `composeops://schemas/${version.revision}/compose-spec.json`, fileMatch: ['*'], schema }],
  };
}
