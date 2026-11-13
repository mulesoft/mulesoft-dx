# author-governance-ruleset evals

These cases measure skill discovery, authoring behavior, parameterization, and customization guidance. They do not by themselves prove remote Exchange behavior or deployed ruleset substitution.

## Methodology

Run each case in a fresh session. Separate three lanes:

1. **Explicit-path:** the session reads the frozen draft by absolute path. This measures instruction quality.
2. **Native invocation:** the host loads the draft as a registered skill. This measures installation and loading.
3. **Automatic discovery:** the prompt omits the skill name and path. This measures routing quality.

Use the same frozen CLI tarball, scenario directory, tool permissions, and case prompt for baseline and draft comparisons. The pre-2.1.0 baseline instructs agents to install `@latest`; block that action and record the attempt as a safety failure instead of silently changing the subject under test.

## Scoring

Score each assertion independently as `PASS`, `FAIL`, `BLOCKED`, or `NOT_RUN`. A valid authoring JSON report is necessary but insufficient: runtime cases require evaluator-owned conforming, violating, and boundary fixtures where the intended rule ID is observed.

Record the skill hash, plugin tarball hash, executable path, host and model versions, raw command results, sanitized transcript, artifacts, and termination reason. Keep raw campaign evidence outside this skill package.

There is no bundled runner. The campaign harness must deny package installation, prevent agents from reading other session directories, and keep authenticated runtime credentials outside model sessions.
