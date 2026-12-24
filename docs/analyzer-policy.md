**English** | [한국어](analyzer-policy.ko.md) · [Documentation Index](guide.md)

# Static Analyzer Policy v1

This reference specifies `AnalyzerPolicyV1`, the versioned static analysis contract shared by `ag-addon` (`extenra-addon`) and `scripts/build-remote.js`.

## Policy Version and Revision

| Field | Value | Meaning |
| --- | --- | --- |
| `policyVersion` | `1` | Major contract version controlling non-security rule compatibility and conformance tests |
| `policyRevision` | `1.0` | Revision incremented when security-critical `CONFIRMED_SINK` rules are tightened |
| Source module | `packages/sdk/src/analyzer-policy.js` | Single source of truth bundled into SDK and runtime tool outputs |

Manifest files in the `6.x` line do not add policy fields to `schemas/addon-manifest.v4.schema.json`. Select the policy at CLI time instead.

## Rule Tiers

| Tier | Default Severity | Change Policy |
| --- | --- | --- |
| `CONFIRMED_SINK` | `error` | Confirmed code-execution, DOM, URI, Blob URL, module, or parse hazards. Security tightening applies immediately with a `policyRevision` bump. |
| `DYNAMIC_TARGET` | `error` | Unresolved dynamic targets on privileged receivers. New non-security restrictions roll out via `warn` before a major `policyVersion` bump. |
| `ANALYZER_LIMIT` | `error` | Static folding, callable-resolution, or bundle analysis budget limits. Changes require passing the conformance corpus without regressions. |

## Rule Catalog

| Rule ID | Tier | Remediation |
| --- | --- | --- |
| `EXA-EVAL-001` | `CONFIRMED_SINK` | Remove dynamic code execution, string timers, constructor escapes, and dynamic `import()`. |
| `EXA-DOM-001` | `CONFIRMED_SINK` | Use declarative `h()` elements, `textContent`, and static non-event attribute names. |
| `EXA-URI-001` | `CONFIRMED_SINK` | Allow only validated `https:` or safe relative URLs; reject scriptable schemes. |
| `EXA-BLOB-001` | `CONFIRMED_SINK` | Prefer `ctx.files.exportText({ filename, content, mimeType })` with an allowlisted MIME type. |
| `EXA-MOD-001` | `CONFIRMED_SINK` | Use static relative CommonJS `require()` calls and safe JSON keys only. |
| `EXA-PARSE-001` | `CONFIRMED_SINK` | Ensure all bundled JavaScript and JSON modules are valid UTF-8 and standard ECMAScript. |
| `EXA-DYN-DOM-001` | `DYNAMIC_TARGET` | Pass static string literals to element creation, attribute, and handler APIs. |
| `EXA-DYN-URI-001` | `DYNAMIC_TARGET` | Validate and normalize URL values through a static helper before assigning URI properties. |
| `EXA-DYN-CALL-001` | `DYNAMIC_TARGET` | Replace dynamic bracket dispatch with a `Map`/`Set` lookup or an explicit allowlisted `switch`. |
| `EXA-LIMIT-FOLD-001` | `ANALYZER_LIMIT` | Simplify the expression using `Map`/`Set`, `Object.hasOwn` lookup helpers, or smaller literal sets. |
| `EXA-LIMIT-CALL-001` | `ANALYZER_LIMIT` | Invoke functions directly or dispatch through an explicit allowlisted `Map` or `switch`. |
| `EXA-LIMIT-BUDGET-001` | `ANALYZER_LIMIT` | Reduce circular shared state or split large generated data into static JSON modules. |
| `EXA-POLICY-001` | `ANALYZER_LIMIT` | Review the reported location and use static declarative host APIs. |

## Allowlisted Export MIME Types

`ctx.files.exportText()` and the static analyzer share the same base allowlist:

- `application/json`
- `text/plain`
- `text/markdown`
- `text/csv`
- `application/yaml`
- `application/x-yaml`
- `text/yaml`
- `application/toml`

Static `Blob`/`File` object URLs also permit fixed non-executable `image/*`, `audio/*`, `video/*`, and `font/*` subtypes defined in `SAFE_NON_EXECUTABLE_MEDIA_MIMES`, with an optional `;charset=utf-8` suffix. Non-ASCII characters, control characters, extra parameters, and `application/octet-stream` are rejected.

## CLI Options and Output

```text
ag-addon <check|dev|build|pack> [--manifest <path>] [--policy <1>] [--format <json|text>] [dir]
```

| Flag | Values | Failure Code |
| --- | --- | --- |
| `--policy` | `1` | `ERR_SDK_UNSUPPORTED_POLICY_VERSION` (exit code `1`) |
| `--format` | `json` (default), `text` | `ERR_INVALID_CLI_OPTION` (exit code `1`) |

Every JSON result from `check`, `dev`, `build`, and `pack` includes:

- `policyVersion`: integer contract version (`1`)
- `policyRevision`: string revision (`"1.0"`)
- `diagnostics`: array of `{ ruleId, tier, severity, file, line, column, message, remediation }` deduplicated by `(ruleId, file, line, column)`
- `errors`: summary string array retained for backwards compatibility

Line and column values map back to original module source files after subtracting wrapper and shebang offsets.
