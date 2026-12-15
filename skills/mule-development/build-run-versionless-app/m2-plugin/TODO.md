# TODO: remove this directory

This is a bundled copy of `org.mule.tools.maven:mule-maven-plugin:4.11.0-SNAPSHOT` and its modules
(`mule-packager`, `mule-classloader-model`, `mule-deployer`, `mule-artifact-tools`). It is here only because
4.11.0 is not on the public MuleSoft Nexus yet. See `PROVENANCE.txt` for the exact commits.

Once mule-maven-plugin 4.11.0 (mule-maven-plugin PR #1107) is released to
`https://repository.mulesoft.org/nexus/content/repositories/releases`:

1. Delete this `m2-plugin/` directory.
2. In `scripts/setup.sh`, set the default `MULE_MAVEN_PLUGIN_VERSION` to `4.11.0` and remove
   `install_bundled_plugin` and the `4.11.0-SNAPSHOT` branch.
3. Drop `*/m2-plugin/**` from `skills/mule-development/package.json` `files`.
4. Update `SKILL.md` ("Where the plugin comes from", Troubleshooting).

The switch validator is a separate artifact (`org.mule.tools.versionless:versionless-validator`, on public
Nexus) and is not in this directory.
