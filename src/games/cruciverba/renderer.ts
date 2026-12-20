import { spawn } from 'node:child_process';
import type { CruciverbaGameState } from './types.js';

export interface RenderCruciverbaOptions {
  revealAll?: boolean;
  pythonBin?: string;
  timeoutMs?: number;
}

const PYTHON_RENDER_SCRIPT = String.raw`
import io
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFont

payload = json.loads(sys.stdin.read())
rows = int(payload["rows"])
cols = int(payload["cols"])
grid = payload["grid"]
numbers = payload["numbers"]
solved_cells = set(payload["solvedCells"])
last_solved_cells = set(payload["lastSolvedCells"])
revealed_cells = set(payload["revealedCells"])
reveal_all = bool(payload["revealAll"])
title = str(payload["title"])
progress = str(payload["progress"])
footer = str(payload["footer"])

FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]
FONT_REG_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]

def load_font(candidates, size):
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except Exception:
                pass
    return ImageFont.load_default()

max_dim = max(rows, cols, 1)
if max_dim <= 8:
    cell = 78
elif max_dim <= 11:
    cell = 66
else:
    cell = 56

pad_x = 40
header_h = 84
footer_h = 56
grid_w = cols * cell
grid_h = rows * cell
width = max(620, grid_w + pad_x * 2)
height = header_h + 28 + grid_h + 28 + footer_h
grid_x = (width - grid_w) // 2
grid_y = header_h + 28

BG = "#F8F6F0"
HEADER_BG = "#1E2430"
HEADER_TEXT = "#F9FAFB"
ACCENT = "#60A5FA"
FOOTER_TEXT = "#4B5563"
BLOCK_FILL = "#1F2937"
CELL_FILL = "#FFFFFF"
CELL_LAST_SOLVED = "#DCFCE7"
CELL_SOLVED = "#F0FDF4"
CELL_REVEALED_END = "#FEF3C7"
CELL_HINT = "#EFF6FF"
BORDER = "#334155"
OUTER_BORDER = "#0F172A"
NUM_COLOR = "#2563EB"
LETTER_COLOR = "#111827"
LETTER_END_COLOR = "#92400E"

img = Image.new("RGB", (width, height), BG)
draw = ImageDraw.Draw(img)

font_title = load_font(FONT_CANDIDATES, 26)
font_sub = load_font(FONT_REG_CANDIDATES, 18)
font_footer = load_font(FONT_REG_CANDIDATES, 16)
font_letter = load_font(FONT_CANDIDATES, max(22, int(cell * 0.56)))
font_num = load_font(FONT_CANDIDATES, max(12, int(cell * 0.24)))

# Header bar
draw.rectangle([0, 0, width, header_h], fill=HEADER_BG)
draw.text((28, 16), title[:48], fill=HEADER_TEXT, font=font_title)
draw.text((28, 50), progress, fill=ACCENT, font=font_sub)

# Outer frame around the grid
draw.rectangle(
    [grid_x - 3, grid_y - 3, grid_x + grid_w + 3, grid_y + grid_h + 3],
    fill=OUTER_BORDER,
)

for r in range(rows):
    for c in range(cols):
        x0 = grid_x + c * cell
        y0 = grid_y + r * cell
        x1 = x0 + cell
        y1 = y0 + cell
        ch = grid[r][c]
        key = f"{r},{c}"

        if ch is None:
            draw.rectangle([x0, y0, x1, y1], fill=BLOCK_FILL, outline="#111827", width=1)
            continue

        is_last = key in last_solved_cells
        is_solved = key in solved_cells
        is_hint = key in revealed_cells

        if is_last:
            fill = CELL_LAST_SOLVED
        elif is_solved:
            fill = CELL_SOLVED
        elif is_hint:
            fill = CELL_HINT
        elif reveal_all:
            fill = CELL_REVEALED_END
        else:
            fill = CELL_FILL

        draw.rectangle([x0, y0, x1, y1], fill=fill, outline=BORDER, width=2)

        num = numbers.get(key)
        if num is not None:
            draw.text((x0 + 5, y0 + 3), str(num), fill=NUM_COLOR, font=font_num)

        show_letter = is_solved or is_hint or reveal_all
        if show_letter:
            letter_fill = LETTER_COLOR if (is_solved or is_hint) else LETTER_END_COLOR
            bbox = draw.textbbox((0, 0), ch, font=font_letter)
            tw = bbox[2] - bbox[0]
            th = bbox[3] - bbox[1]
            tx = x0 + (cell - tw) / 2
            ty = y0 + (cell - th) / 2 + (3 if num is not None else 0) - bbox[1] * 0.15
            draw.text((tx, ty), ch, fill=letter_fill, font=font_letter)

# Footer bar
draw.line([(28, height - footer_h), (width - 28, height - footer_h)], fill="#D6D3D1", width=1)
bbox_f = draw.textbbox((0, 0), footer, font=font_footer)
fw = bbox_f[2] - bbox_f[0]
draw.text(((width - fw) / 2, height - footer_h + 18), footer, fill=FOOTER_TEXT, font=font_footer)

out = io.BytesIO()
img.save(out, format="JPEG", quality=92, subsampling=0)
sys.stdout.buffer.write(out.getvalue())
`;

function buildRenderPayload(game: CruciverbaGameState, revealAll: boolean) {
  const numbers: Record<string, number> = {};
  const solvedCells = new Set<string>();
  const lastSolvedCells = new Set<string>();
  const revealedCells = new Set<string>();

  for (const w of game.words) {
    const startKey = `${w.row},${w.col}`;
    if (numbers[startKey] === undefined) numbers[startKey] = w.number;
    const dr = w.direction === 'V' ? 1 : 0;
    const dc = w.direction === 'O' ? 1 : 0;
    const wordKey = `${w.number}${w.direction}`;
    const isLast = game.lastSolvedKey === wordKey;

    for (let i = 0; i < w.word.length; i++) {
      const cellKey = `${w.row + dr * i},${w.col + dc * i}`;
      if (w.solved) {
        solvedCells.add(cellKey);
        if (isLast) lastSolvedCells.add(cellKey);
      } else if (w.revealedIndices.includes(i)) {
        revealedCells.add(cellKey);
      }
    }
  }

  const solvedCount = game.words.filter((w) => w.solved).length;
  const totalCount = game.words.length;
  const statusLabel = revealAll
    ? `Soluzione completa (${solvedCount}/${totalCount} indovinate)`
    : `${solvedCount}/${totalCount} parole risolte`;

  return {
    rows: game.rows,
    cols: game.cols,
    grid: game.grid,
    numbers,
    solvedCells: [...solvedCells],
    lastSolvedCells: [...lastSolvedCells],
    revealedCells: [...revealedCells],
    revealAll,
    title: `CRUCIVERBA · ${game.theme}`,
    progress: statusLabel,
    footer: revealAll
      ? 'Nuova partita: /cruciverba nuova [tema]'
      : 'Rispondi con: 1O PAROLA  oppure  3V PAROLA  |  /c indizio',
  };
}

/**
 * Renders the current Cruciverba board into a crisp JPEG Buffer using Python Pillow.
 * Zero temporary files on disk; grid JSON passes via stdin and JPEG bytes return via stdout.
 */
export async function renderCruciverbaJpg(
  game: CruciverbaGameState,
  options: RenderCruciverbaOptions = {},
): Promise<Buffer> {
  const pythonBin = options.pythonBin ?? 'python3';
  const timeoutMs = options.timeoutMs ?? 10_000;
  const payload = JSON.stringify(buildRenderPayload(game, Boolean(options.revealAll)));

  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(pythonBin, ['-c', PYTHON_RENDER_SCRIPT], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`Cruciverba JPG renderer timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').slice(0, 500);
        reject(new Error(`Cruciverba JPG renderer exited ${code}: ${stderr}`));
        return;
      }
      const jpg = Buffer.concat(stdoutChunks);
      if (jpg.length < 4 || jpg[0] !== 0xff || jpg[1] !== 0xd8) {
        reject(new Error('Cruciverba JPG renderer did not produce valid JPEG bytes'));
        return;
      }
      resolve(jpg);
    });

    child.stdin.write(payload);
    child.stdin.end();
  });
}
