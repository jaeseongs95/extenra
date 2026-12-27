# Security Policy

**English** | [한국어](SECURITY.ko.md)

## Supported Versions

Security fixes and general updates are provided for the current major release line (`6.x`, currently `6.1.x`). The `5.x` release line (`v5.0.1`) has reached **End of Life (EOL)**; no general bug fixes or feature updates are planned for `5.x`, and only critical security fixes may be backported on an exceptional basis.

| Version | Supported |
| --- | :---: |
| `6.1.x` | Yes |
| `6.0.x` | Security fixes via upgrade to `6.1.x` |
| `5.x` (`v5.0.1`) | End of Life (critical security fixes only) |
| `< 5.0.0` | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, pull requests, or discussions.**

Instead, report vulnerabilities privately through GitHub **Private Vulnerability Reporting**:

1. Open the repository's **Security** tab -> **Advisories** -> **Report a vulnerability**:
   https://github.com/jaeseongs95/extenra/security/advisories/new
2. Include relevant context to help maintainers reproduce and triage the report:
   - Affected Extenra version(s) and runtime environment (OS, Node.js version, Desktop or Remote Web surface)
   - High-level description of the vulnerability class and potential security impact
   - Minimal steps to reproduce and any suggested mitigation or workaround

## Coordinated Disclosure Process

1. **Acknowledgement**: Maintainers aim to acknowledge receipt of private reports within 5 business days.
2. **Investigation & Remediation**: We validate the report privately, develop and test a fix, and prepare a patched release.
3. **Release & Advisory**: After the patched release is published, we publish high-level hardening release notes recommending upgrade and, when applicable, a GitHub Security Advisory (GHSA) crediting the reporter (unless anonymity is requested).

## Scope Notes

- For an overview of Extenra's trust boundaries and isolation guarantees, see [Security Model](docs/security-model.md).
- Issues caused solely by user-modified runtime bundles, unsupported releases, or third-party host applications outside this repository's control may be triaged as out of scope, though defensive reports that improve documentation or validation are welcome.
