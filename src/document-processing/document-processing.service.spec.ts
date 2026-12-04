import { BadRequestException } from '@nestjs/common';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import {
  DocumentProcessingService,
  isSupportedDocumentFile,
  type UploadedDocumentFile,
} from './document-processing.service';

jest.mock('pdf-parse', () => ({
  PDFParse: jest.fn(),
}));

jest.mock('mammoth', () => ({
  __esModule: true,
  default: {
    extractRawText: jest.fn(),
  },
}));

describe('DocumentProcessingService', () => {
  let service: DocumentProcessingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DocumentProcessingService();
  });

  describe('file type validation', () => {
    it('accepts PDF, DOCX, TXT, and CSV files', () => {
      expect(isSupportedDocumentFile('notes.pdf', 'application/pdf')).toBe(
        true,
      );
      expect(
        isSupportedDocumentFile(
          'report.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ),
      ).toBe(true);
      expect(isSupportedDocumentFile('readme.txt', 'text/plain')).toBe(true);
      expect(isSupportedDocumentFile('data.csv', 'text/csv')).toBe(true);
    });

    it('rejects unsupported file extensions', () => {
      expect(isSupportedDocumentFile('image.png', 'image/png')).toBe(false);
      expect(
        isSupportedDocumentFile('script.js', 'application/javascript'),
      ).toBe(false);
    });
  });

  describe('TXT extraction', () => {
    it('extracts and normalizes UTF-8 text from TXT files', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'notes.txt',
        mimetype: 'text/plain',
        size: 32,
        buffer: Buffer.from('\uFEFFHello\r\n\r\n\r\nWorld  ', 'utf8'),
      };

      const result = await service.extractText(file);

      expect(result).toEqual({
        text: 'Hello\n\nWorld',
        format: 'txt',
        characterCount: 12,
      });
    });

    it('throws BadRequestException for whitespace-only TXT files', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'blank.txt',
        mimetype: 'text/plain',
        size: 5,
        buffer: Buffer.from('   \r\n', 'utf8'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('CSV extraction', () => {
    it('extracts readable lines from valid CSV files', async () => {
      const csv = 'name,role\nAlice,"Senior, Engineer"\nBob,Designer\n';
      const file: UploadedDocumentFile = {
        originalname: 'team.csv',
        mimetype: 'text/csv',
        size: Buffer.byteLength(csv),
        buffer: Buffer.from(csv, 'utf8'),
      };

      const result = await service.extractText(file);

      expect(result).toEqual({
        text: 'name | role\nAlice | Senior, Engineer\nBob | Designer',
        format: 'csv',
        characterCount: 51,
      });
    });

    it('throws BadRequestException on malformed CSV', async () => {
      const invalidCsv = 'name,role\n"unterminated,quote';
      const file: UploadedDocumentFile = {
        originalname: 'broken.csv',
        mimetype: 'text/csv',
        size: Buffer.byteLength(invalidCsv),
        buffer: Buffer.from(invalidCsv, 'utf8'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('DOCX extraction', () => {
    it('extracts text from valid DOCX files', async () => {
      const extractRawTextMock = mammoth.extractRawText as jest.Mock;
      extractRawTextMock.mockResolvedValue({
        value: 'Project Overview\r\n\r\nDetails here.',
      });

      const file: UploadedDocumentFile = {
        originalname: 'spec.docx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 128,
        buffer: Buffer.from('fake-docx-bytes'),
      };

      const result = await service.extractText(file);

      expect(extractRawTextMock).toHaveBeenCalledWith({ buffer: file.buffer });
      expect(result).toEqual({
        text: 'Project Overview\n\nDetails here.',
        format: 'docx',
        characterCount: 31,
      });
    });

    it('throws BadRequestException when DOCX parsing fails', async () => {
      const extractRawTextMock = mammoth.extractRawText as jest.Mock;
      extractRawTextMock.mockRejectedValue(new Error('Corrupt zip archive'));

      const file: UploadedDocumentFile = {
        originalname: 'corrupt.docx',
        mimetype:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 64,
        buffer: Buffer.from('bad-docx'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        'Failed to parse DOCX file: Corrupt zip archive',
      );
    });
  });

  describe('PDF extraction', () => {
    it('extracts text and pageCount from valid PDF files and destroys parser', async () => {
      const getTextMock = jest.fn().mockResolvedValue({
        text: 'Page 1 content\n\nPage 2 content',
        total: 2,
      });
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const file: UploadedDocumentFile = {
        originalname: 'manual.pdf',
        mimetype: 'application/pdf',
        size: 256,
        buffer: Buffer.from('%PDF-1.4 fake'),
      };

      const result = await service.extractText(file);

      expect(PDFParse).toHaveBeenCalledWith({ data: file.buffer });
      expect(getTextMock).toHaveBeenCalled();
      expect(destroyMock).toHaveBeenCalled();
      expect(result).toEqual({
        text: 'Page 1 content\n\nPage 2 content',
        format: 'pdf',
        characterCount: 30,
        pageCount: 2,
      });
    });

    it('throws BadRequestException when PDF parsing fails and still destroys parser', async () => {
      const getTextMock = jest
        .fn()
        .mockRejectedValue(new Error('Invalid PDF structure'));
      const destroyMock = jest.fn().mockResolvedValue(undefined);
      (PDFParse as unknown as jest.Mock).mockImplementation(() => ({
        getText: getTextMock,
        destroy: destroyMock,
      }));

      const file: UploadedDocumentFile = {
        originalname: 'broken.pdf',
        mimetype: 'application/pdf',
        size: 64,
        buffer: Buffer.from('not-a-pdf'),
      };

      await expect(service.extractText(file)).rejects.toThrow(
        'Failed to parse PDF file: Invalid PDF structure',
      );
      expect(destroyMock).toHaveBeenCalled();
    });
  });

  describe('invalid and empty files', () => {
    it('rejects missing, empty, and unsupported files', async () => {
      await expect(service.extractText(undefined)).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        service.extractText({
          originalname: 'empty.txt',
          mimetype: 'text/plain',
          size: 0,
          buffer: Buffer.alloc(0),
        }),
      ).rejects.toThrow('Uploaded file is empty.');

      await expect(
        service.extractText({
          originalname: 'image.png',
          mimetype: 'image/png',
          size: 10,
          buffer: Buffer.from('png'),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
