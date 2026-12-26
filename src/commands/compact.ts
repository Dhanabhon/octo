import clipboard from 'clipboardy';
import { DEFAULT_MEMORY_THRESHOLDS, loadConfig } from '../core/config.ts';
import { getMemoryHealth, getNextArchivePath } from '../core/memory.ts';

export interface CompactCommandOptions {
  cwd?: string;
}

export async function runCompactCommand(options: CompactCommandOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const config = await loadConfig(cwd);
  const thresholds = config?.memory ?? DEFAULT_MEMORY_THRESHOLDS;
  const memory = await getMemoryHealth(cwd, thresholds);

  if (!memory.exists) {
    console.error(
      'No .ai/memory/active-state.md found in current directory. Run `octo init` first.',
    );
    process.exitCode = 1;
    return;
  }

  const archivePath = await getNextArchivePath(cwd);
  const statusLabel = memory.needsCompaction ? 'WARNING — exceeds threshold' : 'OK';

  console.error(
    `[octo] Memory health: ${memory.lines}/${memory.maxLines} lines, ~${memory.estimatedTokens}/${memory.maxTokens} tokens (${statusLabel})`,
  );

  const promptLines: string[] = [
    'You are acting as the **orchestrator** (memory scribe) to compact working memory.',
    '',
    'Current `.ai/memory/active-state.md` metrics:',
    `- Lines: ${memory.lines} (target: <= ${memory.maxLines})`,
    `- Estimated tokens: ~${memory.estimatedTokens} (target: <= ${memory.maxTokens})`,
    '',
    'Steps to execute:',
    '1. Read `.ai/memory/active-state.md`, `.ai/memory/core.md`, and completed items in `.ai/handoff/`.',
    '2. **Promote permanent decisions** (architecture rules, invariants, durable conventions) into `.ai/memory/core.md`. Avoid duplicating existing entries.',
    `3. **Archive completed items** and finished milestone notes into \`${archivePath}\` (create the file with a short date/summary header). Remove \`done\` task transcripts and test counts from \`Current Focus\`.`,
    `4. **Rewrite \`.ai/memory/active-state.md\`** concisely under ${memory.maxLines} lines and ~${memory.maxTokens} tokens, keeping only:`,
    '   - Current Focus',
    '   - Active Tasks (links/IDs + status + owner)',
    '   - Open Blockers & HITL Queue',
    '   - Recent Decisions not yet promoted',
    '   - Immediate Next Actions',
    '5. Do not delete active blockers, open `hitl_required` items, or unfinished tasks.',
    '6. Run `octo status` to verify Memory Health is OK after compaction.',
  ];

  const prompt = promptLines.join('\n');
  console.log(prompt);

  try {
    await clipboard.write(prompt);
    console.error('\n[octo] Compaction prompt copied to clipboard.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[octo] Warning: could not copy to clipboard (${message}).`);
  }
}
