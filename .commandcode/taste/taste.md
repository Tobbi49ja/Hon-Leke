# Taste

- After multi-file changes, wants a concise summary of the changed files (grouped, with what changed in each) at the end of the response. Confidence: 0.65
- Prefers to run one-off migration/backfill scripts himself: the assistant should write the script but not execute it ("Do not run it; I'll run it"). Confidence: 0.6
- Does not want the agent running dependency installs (`Do NOT run npm install`); dependency/install commands are his to run. Confidence: 0.6
