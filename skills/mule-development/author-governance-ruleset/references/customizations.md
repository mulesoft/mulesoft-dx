# Ruleset Customizations

Use the same JSON wrapper for authoring validation and runtime API validation. Overrides are keyed by rule and parameter, not by ruleset coordinates.

## Shared Customization Format

Save one wrapper object as `customization.json`:

```json
{
  "customization": {
    "rules": {
      "operation-description": {
        "parameters": {
          "minimum_description_length": "20"
        }
      }
    }
  }
}
```

```bash
anypoint-cli-v4 governance:ruleset:validate-authoring ruleset.yaml \
  --customization customization.json --json
```

Values are strings, including numeric overrides. Authoring validation checks a single ruleset file and rejects unknown rules or parameters. This is a preventative check, not a runtime rejection guarantee.

## Runtime Scope

Pass the same file unchanged to `governance:api:validate`:

```bash
anypoint-cli-v4 governance:api:validate <project> \
  --rulesets ruleset.yaml --customization customization.json
```

The same override applies to all effective selected rulesets with a matching rule and parameter: local files, explicitly selected remote rulesets, and rulesets already declared as validation dependencies in the project descriptor. This command does not automatically retrieve rulesets from governance profiles. Unknown rule or parameter entries are ignored with a nonfatal diagnostic; inspect those diagnostics rather than assuming the override took effect.

Do not include public asset coordinates or synthetic local identifiers in the customization, and do not use a runtime array. Remote asset coordinates may still select a ruleset, but do not scope this override. If two selected rulesets declare the same rule and parameter, both receive the value. To change only one, use distinct names or validate separately; do not promise per-ruleset targeting.

Test matching names across multiple selected rulesets, unknown-entry diagnostics, and a fresh default run without `--customization`. Do not assume overrides persist between CLI processes.
