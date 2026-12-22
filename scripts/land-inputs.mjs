// Only for the lander's dedicated worktree. Git clean leaves ignored markers behind.
import { lstatSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const inputs = ['.harness-session', '.harness-id', '.harness-born', '.harness-check'];

export function refreshInputs(source, worktree, who) {
  if (realpathSync(source) === realpathSync(worktree))
    throw new Error('expected a separate worktree');
  for (const file of inputs) rmSync(join(worktree, file), { force: true });
  const values = inputs.map((file) => {
    const path = join(source, file);
    if (!lstatSync(path).isFile()) throw new Error(`expected a regular file: ${file}`);
    const value = readFileSync(path, 'utf8');
    if (!value.trim()) throw new Error(`empty input: ${file}`);
    return value;
  });
  if (values[0].trim().toUpperCase() !== who.letter) throw new Error('session letter changed');
  if (values[1].trim() !== who.session) throw new Error('session ID changed');
  // readiness() validates the check marker against the worktree's tree and base.
  inputs.forEach((file, i) =>
    writeFileSync(join(worktree, file), values[i], { flag: 'wx', mode: 0o600 }),
  );
}
