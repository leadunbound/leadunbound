# Decisions
Decisions about priority and scope that the other documents do not record. Newest first.

## 2027-01-01: local CLI adapters come before direct API work
The maintainer confirmed that LeadUnbound is CLI-first, not API-first. This sets the order of existing work. It adds no feature and removes none.

- The first two providers are the Claude Code CLI, then the OpenAI Codex CLI, through the local agent runner ([AI providers](AI_PROVIDERS.md)).
- The intended sign-in is the user's own subscription through the vendor's official CLI, where that use is permitted.
- Grok Build, Ollama and further direct API integration work are postponed. What exists stays.
- AI tasks are still started by a person. Agents do not call AI on their own.
- Every adapter stays disabled until it passes all gates.
