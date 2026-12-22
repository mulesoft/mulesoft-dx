// maven-version.mjs — the local Maven version gate used by validate_prerequisites.mjs (Step 1).
// MMP 4.10.5 and MUnit 3.7.7 validate Maven 3.9.0 through 3.10.0, so the skill accepts the
// 3.9.x and 3.10.x lines (any patch). Maven 4.x is not supported.

export const MAVEN_REQUIRED_MAJOR = 3;
export const MAVEN_SUPPORTED_MINORS = [9, 10];
export const MAVEN_REQUIRED_LABEL = MAVEN_SUPPORTED_MINORS.map((m) => `${MAVEN_REQUIRED_MAJOR}.${m}.x`).join(' or ');

/**
 * Parse "Apache Maven 3.9.6 (...)" from `mvn -v` output.
 * @param {string} out
 * @returns {{major:number, minor:number, patch:number, version:string}|null}
 */
export function parseMavenVersion(out) {
  const m = /Apache Maven\s+(\d+)\.(\d+)(?:\.(\d+))?/i.exec(out);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: m[3] ? Number(m[3]) : 0,
    version: `${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}`,
  };
}

/** @returns {boolean} True when the parsed version is on a supported line (3.9.x or 3.10.x, any patch). */
export function isMavenOnRequiredLine(v) {
  return v.major === MAVEN_REQUIRED_MAJOR && MAVEN_SUPPORTED_MINORS.includes(v.minor);
}
