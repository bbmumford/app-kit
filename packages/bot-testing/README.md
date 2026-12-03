# @bbmumford/bot-testing

The harness every agent and app runs (a dev dependency):

- a fake token issuer (Bot Framework and Entra tokens with their key sets);
- a fake Bot Connector that records sends and answers like Teams does (400 BadArgument, 403 not installed, 403 MessageWritesBlocked, 404, 429);
- activity and turn factories;
- a scripted model, with `say`, `callTool` and `proposeSteps`;
- an in-process wire from an HTTP client to an MCP server;
- evaluation glue;
- the contract suites:
  - the verifier refuses each bad token with its reason;
  - the claim store is first writer wins;
  - tool sources have valid schemas, and their writes need a receipt bound to the person and the input, used once;
  - the safety cases every agent runs.

MIT licensed. Not published: apps consume it as a vendored copy until the repository owner decides otherwise.
