# Ruleset Customizations

There are two intentionally different JSON formats.

## Authoring Validation Format

Use one wrapper object with `governance:ruleset:validate-authoring` to catch local mistakes before runtime:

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

Values are strings. This validation is preventative: it can reject unknown rules or parameters locally, while runtime may ignore them. Do not describe a local error as a runtime contract.

## Runtime Format

Use an array of GAV-scoped entries with `governance:api:validate`:

```json
[
  {
    "gav": ["group-id", "asset-id", "version"],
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
]
```

For local rulesets passed through `--rulesets`, use `local-dependency/ruleset<N>/1.0.0`, where `N` is the zero-based order in the command. For example, the second local ruleset is `local-dependency/ruleset1/1.0.0`.

An unmatched GAV has no effect. If multiple entries match a GAV, the last one wins and APB reports a diagnostic. Keep one entry per GAV unless the replacement behavior is deliberate and tested.
