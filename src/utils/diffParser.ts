export interface DiffLine {
  type: 'context' | 'add' | 'remove' | 'hunk';
  oldLineNo: number | null;
  newLineNo: number | null;
  text: string;
}

export interface SplitDiffRow {
  left: DiffLine | null;
  right: DiffLine | null;
  isHunk?: boolean;
  hunkHeader?: string;
}

export interface ParsedFileDiff {
  path: string;
  additions: number;
  deletions: number;
  lines: DiffLine[];
  splitRows: SplitDiffRow[];
}

export interface ParsedDiffSummary {
  files: ParsedFileDiff[];
  totalAdditions: number;
  totalDeletions: number;
}

const HUNK_REGEX = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(rawDiff: string): ParsedDiffSummary {
  if (!rawDiff || !rawDiff.trim()) {
    return { files: [], totalAdditions: 0, totalDeletions: 0 };
  }

  const files: ParsedFileDiff[] = [];
  const rawLines = rawDiff.split('\n');

  let currentFile: ParsedFileDiff | null = null;
  let oldLine = 0;
  let newLine = 0;

  const finalizeFile = () => {
    if (!currentFile) return;
    currentFile.splitRows = buildSplitRows(currentFile.lines);
    files.push(currentFile);
  };

  for (const line of rawLines) {
    if (line.startsWith('diff --git ')) {
      finalizeFile();
      const match = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
      const filePath = match ? match[2] : line.replace('diff --git ', '').trim();
      currentFile = {
        path: filePath,
        additions: 0,
        deletions: 0,
        lines: [],
        splitRows: [],
      };
      oldLine = 0;
      newLine = 0;
      continue;
    }

    if (!currentFile) {
      if (line.startsWith('+++ b/')) {
        currentFile = {
          path: line.slice(6).trim(),
          additions: 0,
          deletions: 0,
          lines: [],
          splitRows: [],
        };
      }
      continue;
    }

    if (
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('\\ No newline')
    ) {
      continue;
    }

    const hunkMatch = line.match(HUNK_REGEX);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      currentFile.lines.push({
        type: 'hunk',
        oldLineNo: null,
        newLineNo: null,
        text: line,
      });
      continue;
    }

    if (line.startsWith('+')) {
      currentFile.additions += 1;
      currentFile.lines.push({
        type: 'add',
        oldLineNo: null,
        newLineNo: newLine++,
        text: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      currentFile.deletions += 1;
      currentFile.lines.push({
        type: 'remove',
        oldLineNo: oldLine++,
        newLineNo: null,
        text: line.slice(1),
      });
    } else if (line.startsWith(' ') || line === '') {
      if (oldLine > 0 || newLine > 0) {
        currentFile.lines.push({
          type: 'context',
          oldLineNo: oldLine++,
          newLineNo: newLine++,
          text: line.startsWith(' ') ? line.slice(1) : line,
        });
      }
    }
  }

  finalizeFile();

  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

  return { files, totalAdditions, totalDeletions };
}

export function buildSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === 'hunk') {
      rows.push({ left: null, right: null, isHunk: true, hunkHeader: cur.text });
      i += 1;
      continue;
    }
    if (cur.type === 'context') {
      rows.push({ left: cur, right: cur });
      i += 1;
      continue;
    }

    // Group contiguous remove/add blocks to pair them side-by-side
    const removes: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'remove') {
      removes.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i += 1;
    }
    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({
        left: removes[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}
