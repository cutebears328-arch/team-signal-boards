export interface HexFinding {
  file: string;
  line: number;
  match: string;
}

export function exemptSourceFiles(
  templateManifest: string | null,
): Set<string> {
  const exempt = new Set(["src/index.css"]);
  if (templateManifest === null) return exempt;
  const managed = (
    JSON.parse(templateManifest) as { managed_files?: Record<string, string> }
  ).managed_files;
  for (const file of Object.keys(managed ?? {})) exempt.add(file);
  return exempt;
}

export function hexColorFindings(file: string, source: string): HexFinding[] {
  const findings: HexFinding[] = [];
  source.split("\n").forEach((line, i) => {
    const match = line.match(/#[0-9a-fA-F]{3,8}\b/);
    if (match && !line.trimStart().startsWith("//")) {
      findings.push({ file, line: i + 1, match: match[0] });
    }
  });
  return findings;
}

export const SHOWN_HEX_FINDINGS = 10;

export function hexFindingLine(finding: HexFinding): string {
  return (
    `${finding.file}:${finding.line} hardcodes the colour ${finding.match}. ` +
    "Use a theme token from src/index.css (text-foreground, bg-primary) or add one there."
  );
}

export function hexFindingLines(findings: HexFinding[]): string[] {
  const lines = findings.slice(0, SHOWN_HEX_FINDINGS).map(hexFindingLine);
  if (findings.length > SHOWN_HEX_FINDINGS) {
    lines.push(
      `and ${findings.length - SHOWN_HEX_FINDINGS} more hardcoded colours`,
    );
  }
  return lines;
}

export function hexCheckName(findings: HexFinding[]): string {
  if (findings.length === 0)
    return "no hex colour outside src/index.css and the managed files";
  const first = hexFindingLine(findings[0]);
  return findings.length === 1 ? first : `${first} (1 of ${findings.length})`;
}
