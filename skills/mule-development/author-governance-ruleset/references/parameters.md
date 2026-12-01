# Ruleset Parameters

Use parameters only for consumer-configurable scalar policy choices. A parameter replaces a complete YAML value; partial string interpolation is unsupported.

```yaml
minLength: '${{minimum_description_length:10}}'
pattern: '${{version_pattern:^v[0-9]+$}}'
```

## Supported Locations

| Parameter type | Supported constraints |
| --- | --- |
| Integer | `minCount`, `maxCount`, `exactCount`, `minLength`, `maxLength`, `exactLength`, and qualified `atLeast` or `atMost` `count` |
| Number | `minInclusive`, `minExclusive`, `maxInclusive`, `maxExclusive` |
| String | `pattern` |

`count` is parameterizable only inside an `atLeast` or `atMost` qualification. All other locations are unsupported, including target classes, property paths, rule messages, arrays, `datatype`, `in`, `containsAll`, `containsSome`, `uniqueValues`, and Rego.

## Naming and Defaults

- Names begin with a letter or underscore and continue with letters, digits, or underscores.
- A name may occur only once across the entire ruleset, even in separate rules.
- `owned_by_mulesoft` is reserved.
- Integer defaults are non-negative runtime integers. Do not use `1.0`, hexadecimal values, or invalid leading-zero forms such as `08`.
- Numeric defaults are finite runtime numbers.
- Pattern defaults must be runtime string scalars. Do not add quotes inside the placeholder default to force a YAML string: `${{format:"true"}}` retains the quote characters as part of the regex. Prefer an unambiguous equivalent such as `^(?:true)$`.

Run authoring validation after adding or changing a declaration:

```bash
anypoint-cli-v4 governance:ruleset:validate-authoring ruleset.yaml --json
```

Inspect `parameters` in the JSON report. It contains the rule, parameter name, constraint, default, type, and source location.
