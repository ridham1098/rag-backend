import { BadRequestException, Injectable } from '@nestjs/common';
import { parse as parseCsv } from 'csv-parse/sync';
import mammoth from 'mammoth';
import { extname } from 'node:path';
import { PDFParse } from 'pdf-parse';

export interface UploadedDocumentFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export type SupportedDocumentFormat = 'pdf' | 'docx' | 'txt' | 'csv';

export interface ExtractedDocumentText {
  text: string;
  format: SupportedDocumentFormat;
  characterCount: number;
  pageCount?: number;
}

const ALLOWED_EXTENSION_MIMES: Record<string, readonly string[]> = {
  '.pdf': ['application/pdf'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'application/csv', 'application/vnd.ms-excel'],
};

const EXTENSION_TO_FORMAT: Record<string, SupportedDocumentFormat> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.csv': 'csv',
};

/**
 * Validates that an uploaded file has a supported extension (PDF, DOCX, TXT, CSV)
 * and a compatible MIME type.
 */
export function isSupportedDocumentFile(
  filename: string,
  mimetype: string,
): boolean {
  const ext = extname(filename).toLowerCase();
  const allowedMimes = ALLOWED_EXTENSION_MIMES[ext];
  if (!allowedMimes) {
    return false;
  }
  return (
    allowedMimes.includes(mimetype) || mimetype === 'application/octet-stream'
  );
}

@Injectable()
export class DocumentProcessingService {
  /**
   * Validates an uploaded file and extracts readable text from PDF, DOCX, TXT,
   * or CSV buffers. Kept separate from chunking and embeddings.
   */
  async extractText(
    file: UploadedDocumentFile | undefined,
  ): Promise<ExtractedDocumentText> {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    if (!isSupportedDocumentFile(file.originalname, file.mimetype)) {
      throw new BadRequestException(
        'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
      );
    }

    if (!file.buffer || file.size === 0 || file.buffer.length === 0) {
      throw new BadRequestException('Uploaded file is empty.');
    }

    const format = this.resolveFormat(file.originalname);

    let rawText: string;
    let pageCount: number | undefined;

    switch (format) {
      case 'pdf': {
        const pdfResult = await this.extractPdf(file.buffer);
        rawText = pdfResult.text;
        pageCount = pdfResult.pageCount;
        break;
      }
      case 'docx':
        rawText = await this.extractDocx(file.buffer);
        break;
      case 'txt':
        rawText = this.extractTxt(file.buffer);
        break;
      case 'csv':
        rawText = this.extractCsv(file.buffer);
        break;
    }

    const normalizedText = this.normalizeText(rawText);
    if (!normalizedText) {
      throw new BadRequestException(
        'No readable text could be extracted from the uploaded file.',
      );
    }

    return {
      text: normalizedText,
      format,
      characterCount: normalizedText.length,
      ...(pageCount !== undefined ? { pageCount } : {}),
    };
  }

  private resolveFormat(filename: string): SupportedDocumentFormat {
    const ext = extname(filename).toLowerCase();
    const format = EXTENSION_TO_FORMAT[ext];
    if (!format) {
      throw new BadRequestException(
        'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
      );
    }
    return format;
  }

  private async extractPdf(
    buffer: Buffer,
  ): Promise<{ text: string; pageCount: number }> {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return {
        text: result.text ?? '',
        pageCount: result.total,
      };
    } catch (error) {
      const detail =
        error instanceof Error && error.message ? `: ${error.message}` : '';
      throw new BadRequestException(`Failed to parse PDF file${detail}`);
    } finally {
      await parser.destroy().catch(() => undefined);
    }
  }

  private async extractDocx(buffer: Buffer): Promise<string> {
    try {
      const result = await mammoth.extractRawText({ buffer });
      return result.value ?? '';
    } catch (error) {
      const detail =
        error instanceof Error && error.message ? `: ${error.message}` : '';
      throw new BadRequestException(`Failed to parse DOCX file${detail}`);
    }
  }

  private extractTxt(buffer: Buffer): string {
    return buffer.toString('utf8');
  }

  private extractCsv(buffer: Buffer): string {
    try {
      const content = buffer.toString('utf8').replace(/^\uFEFF/, '');
      const records = parseCsv(content, {
        skip_empty_lines: true,
        relax_column_count: true,
      }) as string[][];

      const lines = records
        .map((row) =>
          row
            .map((cell) => cell.trim())
            .filter((cell) => cell.length > 0)
            .join(' | '),
        )
        .filter((line) => line.length > 0);

      return lines.join('\n');
    } catch (error) {
      const detail =
        error instanceof Error && error.message ? `: ${error.message}` : '';
      throw new BadRequestException(`Failed to parse CSV file${detail}`);
    }
  }

  private normalizeText(text: string): string {
    return text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}
