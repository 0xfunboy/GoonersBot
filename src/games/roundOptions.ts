import type { RoundMetadata } from './roundStore.js';

export type RoundLevel = 'facile' | 'standard' | 'difficile';
export interface RoundOptions {
  cooperative?: boolean;
  difficulty?: RoundLevel | 'auto';
}

/** Only explicit leading flags are special. Plain words, including "facile", remain themes. */
export function parseRoundOptions(
  args: string[],
): { options: RoundOptions; theme?: string } | null {
  const options: RoundOptions = {};
  let index = 0;
  while (args[index]?.startsWith('--')) {
    const flag = args[index++]!.toLowerCase();
    if (flag === '--') break;
    if (flag === '--coop') options.cooperative = true;
    else if (
      !options.difficulty &&
      ['--auto', '--facile', '--standard', '--difficile'].includes(flag)
    ) {
      options.difficulty = flag.slice(2) as RoundOptions['difficulty'];
    } else return null;
  }
  const theme = args.slice(index).join(' ').trim();
  return { options, ...(theme ? { theme } : {}) };
}

export function adaptiveLevel(
  last: Array<{ status: string; wrongAttempts?: number; currentStrikes?: number }>,
): RoundLevel {
  if (last.length < 2) return 'standard';
  const recent = last.slice(0, 3);
  const comfortable = recent.filter(
    (row) => row.status === 'won' && (row.wrongAttempts ?? row.currentStrikes ?? 0) <= 2,
  );
  if (comfortable.length >= 2) return 'difficile';
  const struggles = recent.filter(
    (row) => row.status !== 'won' || (row.wrongAttempts ?? row.currentStrikes ?? 0) >= 5,
  );
  return struggles.length >= 2 ? 'facile' : 'standard';
}

export function teamSummary(game: RoundMetadata): string {
  const points = (game.scores ?? []).reduce((sum, event) => sum + event.points, 0);
  return 'Squadra · ' + (game.teamIds?.length ?? 0) + ' in gioco · ' + points + ' pt totali';
}

export function roundNotes(game: RoundMetadata & { status: string }, command: 'p' | 'c'): string[] {
  const notes: string[] = [];
  if (game.level) notes.push('Livello ' + game.level + (game.adaptive ? ' (automatico)' : ''));
  if (game.teamIds) {
    notes.push(teamSummary(game));
    if (game.status === 'active')
      notes.push('/' + command + ' entra · /' + command + ' esci · /' + command + ' squadra');
  }
  return notes;
}
