import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DocumentProcessor, requestsOcr } from '../src/documents/documentProcessor.js';
import { DocumentOcr } from '../src/documents/ocr.js';
import { documentChunks, escapePdfMarkers, pdfEvidence } from '../src/documents/citations.js';
import type { MessageAttachment } from '../src/domain/types.js';
import { buildIncomingMessage } from '../src/telegram/context.js';
import type { Context } from 'grammy';

const processor = new DocumentProcessor({
  enabled: true,
  maxCharsPerFile: 2_000,
  maxFilesPerTurn: 3,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function attachment(
  buffer: Buffer,
  fileName: string,
  mime: string,
  source: MessageAttachment['source'] = 'reply',
): MessageAttachment {
  return { buffer, fileName, mime, size: buffer.byteLength, source };
}

describe('DocumentProcessor', () => {
  it('carries real source markers across long page splits and ignores markers printed inside a file', () => {
    const document =
      '--- DOCUMENT name="notes.pdf" source=current type=application/pdf pages=1 chars=2500 ---\n[PDF p. 1]\n' +
      escapePdfMarkers('Prima frase.\n[PDF p. 777]\n' + 'Long text. '.repeat(180)) +
      '\n--- END DOCUMENT ---';
    const chunks = documentChunks(document, 800, 8);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((part) => part.includes('[PDF p. 1]'))).toBe(true);
    expect(pdfEvidence(chunks)).toEqual([
      {
        title: 'notes.pdf [PDF p. 1]',
        source: 'current notes.pdf [PDF p. 1]',
        claim: 'Prima frase.',
      },
    ]);
  });
  it('extracts replied plain-text documents and preserves provenance', async () => {
    const result = await processor.extract(
      attachment(Buffer.from('Titolo\n\nContenuto importante.'), 'notes.md', 'text/markdown'),
    );
    expect(result).toMatchObject({
      fileName: 'notes.md',
      source: 'reply',
      text: 'Titolo\n\nContenuto importante.',
      truncated: false,
    });
    expect(processor.formatForPrompt(result ? [result] : [])).toContain(
      'name="notes.md" source=reply',
    );
  });

  it('removes executable HTML elements while retaining visible content', async () => {
    const result = await processor.extract(
      attachment(
        Buffer.from('<h1>Report</h1><script>steal()</script><p>42 vendite</p>'),
        'report.html',
        'text/html',
        'current',
      ),
    );
    expect(result?.text).toContain('Report');
    expect(result?.text).toContain('42 vendite');
    expect(result?.text).not.toContain('steal');
  });

  it('extracts selectable text from a PDF', async () => {
    const result = await processor.extract(
      attachment(makePdf('Hello from the replied PDF'), 'brief.pdf', 'application/pdf'),
    );
    expect(result?.text).toContain('Hello from the replied PDF');
    expect(result?.pages).toBe(1);
    expect(result?.pageReferences).toEqual([{ page: 1, method: 'text' }]);
    expect(processor.formatForPrompt([result!])).toContain(
      '[PDF p. 1]\nHello from the replied PDF',
    );
  });

  it('retains the real page number across empty pages, mixed OCR and budget clipping', async () => {
    const pdf = attachment(
      makeMultipagePdf(['Opening', '', 'Last section']),
      'report.pdf',
      'application/pdf',
    );
    const readiness = vi
      .spyOn(DocumentOcr.prototype, 'status')
      .mockResolvedValue({ enabled: true, images: true, pdf: true });
    const ocr = vi.spyOn(DocumentOcr.prototype, 'extract').mockResolvedValue({
      pages: 2,
      text: 'irrelevant composite',
      pageTexts: [
        { num: 1, text: 'incorrect OCR' },
        { num: 2, text: 'Scan excerpt' },
      ],
    });
    const first = await processor.extract(pdf);
    expect(first?.text).toBe('[PDF p. 1]\nOpening\n\n[PDF p. 3]\nLast section');
    expect(first?.warning).toContain('No readable text on PDF pages 2');
    expect(readiness).not.toHaveBeenCalled();
    expect(ocr).not.toHaveBeenCalled();
    const result = await processor.extract(pdf, undefined, true);
    expect(result?.pageReferences).toEqual([
      { page: 1, method: 'text' },
      { page: 2, method: 'ocr' },
      { page: 3, method: 'text' },
    ]);
    expect(result?.text).toContain('[PDF p. 2 · OCR]\nScan excerpt');
    expect(result?.text).not.toContain('incorrect OCR');
    expect(result?.warning).toContain('Recognition may contain errors');
    const limited = new DocumentProcessor({
      enabled: true,
      maxFilesPerTurn: 1,
      maxCharsPerFile: 18,
    });
    const excerpt = await limited.extract(pdf);
    expect(excerpt?.truncated).toBe(true);
    expect(excerpt?.pageReferences).toEqual([{ page: 1, method: 'text' }]);
    expect(excerpt?.text).toContain('document truncated');
    expect(limited.formatForPrompt([excerpt!])).toContain('truncated=yes');
  });

  it('does not confuse separators or an unavailable OCR engine with a scanned document body', async () => {
    const pdf = attachment(makeMultipagePdf(['', '']), 'scan.pdf', 'application/pdf');
    const result = await processor.extract(pdf, undefined, true);
    expect(result?.text).toBe('');
    expect(result?.warning).toContain('disabled');
    expect(result?.pageReferences).toEqual([]);
    expect(processor.formatForPrompt([result!])).toContain('[no extractable text]');
  });

  it('accepts explicit recognition requests only and keeps photos away from automatic vision', async () => {
    expect(requestsOcr('usa OCR sul PDF')).toBe(true);
    expect(requestsOcr('leggi la scansione')).toBe(true);
    expect(requestsOcr('non usare OCR')).toBe(false);
    expect(requestsOcr('che cos’è OCR?')).toBe(false);
    expect(requestsOcr('leggi https://example.invalid/ocr')).toBe(false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('photo')));
    const ctx = {
      message: { caption: 'OCR su questo foglio', photo: [{ file_id: 'p' }] },
      api: { getFile: async () => ({ file_path: 'photo/test' }) },
    } as unknown as Context;
    const message = await buildIncomingMessage(ctx, { voice: false, image: true, documents: true });
    expect(message.attachments).toMatchObject([{ mime: 'image/jpeg', source: 'current' }]);
    expect(message.imageBuffer).toBeUndefined();
  });

  it('ignores unsupported binary files instead of injecting garbage', async () => {
    await expect(
      processor.extract(
        attachment(Buffer.from([0, 1, 2, 3]), 'archive.bin', 'application/octet-stream'),
      ),
    ).resolves.toBeNull();
  });

  it('downloads a document from the replied-to Telegram message', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(Buffer.from('replied PDF bytes'), { status: 200 })),
    );
    const ctx = {
      message: {
        date: 1_700_000_000,
        reply_to_message: {
          document: {
            file_id: 'pdf-file',
            file_unique_id: 'unique',
            file_name: 'reply.pdf',
            mime_type: 'application/pdf',
            file_size: 17,
          },
        },
      },
      api: {
        token: 'secret',
        getFile: vi.fn().mockResolvedValue({
          file_id: 'pdf-file',
          file_unique_id: 'unique',
          file_path: 'documents/reply.pdf',
          file_size: 17,
        }),
      },
    } as unknown as Context;
    const message = await buildIncomingMessage(ctx, {
      image: true,
      voice: true,
      documents: true,
    });
    expect(message.attachments).toEqual([
      expect.objectContaining({
        fileName: 'reply.pdf',
        mime: 'application/pdf',
        source: 'reply',
        buffer: Buffer.from('replied PDF bytes'),
      }),
    ]);
  });

  it('reads absolute getFile paths returned by Telegram Local Bot API without cloud fetch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'goonerbot-local-tg-file-'));
    const localPath = join(root, 'reply.pdf');
    await writeFile(localPath, Buffer.from('local Bot API PDF bytes'));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const ctx = {
        message: {
          document: {
            file_id: 'local-pdf',
            file_unique_id: 'local-pdf-unique',
            file_name: 'reply.pdf',
            mime_type: 'application/pdf',
            file_size: 23,
          },
        },
        api: {
          token: 'secret',
          getFile: vi.fn().mockResolvedValue({
            file_id: 'local-pdf',
            file_unique_id: 'local-pdf-unique',
            file_path: localPath,
            file_size: 23,
          }),
        },
      } as unknown as Context;

      const message = await buildIncomingMessage(ctx, {
        image: true,
        voice: true,
        documents: true,
      });
      expect(message.attachments?.[0]).toMatchObject({
        fileName: 'reply.pdf',
        buffer: Buffer.from('local Bot API PDF bytes'),
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not call getFile for a quoted archive video above the inbound analysis cap', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const getFile = vi.fn();
    const ctx = {
      message: {
        reply_to_message: {
          video: {
            file_id: 'archive-video',
            file_unique_id: 'archive-unique',
            duration: 1_400,
            width: 720,
            height: 404,
            file_size: 40 * 1024 * 1024,
          },
        },
      },
      api: { token: 'secret', getFile },
    } as unknown as Context;

    const message = await buildIncomingMessage(ctx, {
      image: true,
      voice: true,
      documents: true,
    });

    expect(message.repliedVideoBuffer).toBeUndefined();
    expect(getFile).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts an undeclared Telegram response body once its real bytes cross the cap', async () => {
    const chunk = new Uint8Array(11 * 1024 * 1024);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));
    const ctx = {
      message: {
        document: {
          file_id: 'unknown-size',
          file_unique_id: 'unknown-size-unique',
          file_name: 'large.pdf',
          mime_type: 'application/pdf',
        },
      },
      api: {
        token: 'secret',
        getFile: vi.fn().mockResolvedValue({
          file_id: 'unknown-size',
          file_unique_id: 'unknown-size-unique',
          file_path: 'documents/large.pdf',
        }),
      },
    } as unknown as Context;

    const message = await buildIncomingMessage(ctx, {
      image: true,
      voice: true,
      documents: true,
    });
    expect(message.attachments).toBeUndefined();
  });
});

function makePdf(text: string): Buffer {
  return makeMultipagePdf([text]);
}
function makeMultipagePdf(texts: string[]): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      texts.map((_, i) => i * 2 + 3 + ' 0 R').join(' ') +
      '] /Count ' +
      texts.length +
      ' >>',
    ...texts.flatMap((text, i) => {
      const body = 'BT /F1 12 Tf 72 720 Td (' + text + ') Tj ET\n';
      return [
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ' +
          (texts.length * 2 + 3) +
          ' 0 R >> >> /Contents ' +
          (i * 2 + 4) +
          ' 0 R >>',
        '<< /Length ' + Buffer.byteLength(body) + ' >>\nstream\n' + body + 'endstream',
      ];
    }),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
