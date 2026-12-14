# TODO: remove this directory

This is a bundled copy of `org.mule.tools.maven:mule-maven-plugin:4.11.0-SNAPSHOT` and its modules
(`mule-packager`, `mule-classloader-model`, `mule-deployer`, `mule-artifact-tools`). It is here only because
4.11.0 is not on the public MuleSoft Nexus yet.

Once mule-maven-plugin 4.11.0 (mule-maven-plugin PR #1107) is released to
`https://repository.mulesoft.org/nexus/content/repositories/releases`:

1. Delete this `m2-plugin/` directory.
2. In `scripts/setup.sh`, set the default `MULE_MAVEN_PLUGIN_VERSION` to `4.11.0` and remove
   `install_bundled_plugin` and the `4.11.0-SNAPSHOT` branch.
3. Drop `*/m2-plugin/**` from `skills/mule-development/package.json` `files`.
4. Update `SKILL.md` ("What's bundled", "Where the plugin comes from", Troubleshooting).

The switch validator is a separate artifact (`org.mule.tools.versionless:versionless-validator`) and is
not in this directory.

Note: this copy is from 2026-09-03 and predates the `groupId`/`artifactId` `project-manifest.json`
format. It fails on current manifests (`connector entry with no 'name'`). Until removal, refresh it
from a current mule-maven-plugin build, or rely on `MULE_MAVEN_PLUGIN_LOCAL_DIR`.
