# Security

Morph runs a model on your computer, runs the programs it writes in a sandbox, and can run shell commands that you
approve. [docs/safety.md](docs/safety.md) says what it can reach and which limits are known.

## Report a problem

Please do not open a public issue. Use **Report a vulnerability** on the
[Security tab](https://github.com/krzysztoff1/morph/security/advisories/new). Say which version you use
(`morph --version`), and how to repeat the problem.

These matter most:

- a board's program that reaches the network, the page around it, or files
- SQL that writes, or that reads a file
- another website that can call Morph's local server
- a board turn that gets past its read-only commands with the default rights
- a recipe that runs without approval

`rights full` and your own Claude Code session have your rights by design, so what they can do is not a vulnerability.

## Versions

Fixes go into the newest version only.
