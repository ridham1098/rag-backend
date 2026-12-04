import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DocumentProcessingService } from '../document-processing/document-processing.service';
import { Chunk, Document, DocumentStatus } from '../entities';
import {
  DocumentsService,
  isSupportedDocumentFile,
  type UploadedDocumentFile,
} from './documents.service';

describe('DocumentsService', () => {
  let service: DocumentsService;
  let documentRepository: {
    create: jest.Mock;
    save: jest.Mock;
    find: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };
  let chunkRepository: {
    delete: jest.Mock;
  };
  let documentProcessingService: {
    extractText: jest.Mock;
  };

  beforeEach(async () => {
    documentRepository = {
      create: jest.fn((data: Partial<Document>) => data as Document),
      save: jest.fn(async (doc: Document) =>
        Object.assign(
          new Document(),
          {
            id: '11111111-1111-1111-1111-111111111111',
            createdAt: new Date('2026-12-01T00:00:00Z'),
          },
          doc,
        ),
      ),
      find: jest.fn(),
      findOne: jest.fn(),
      delete: jest.fn(),
    };

    chunkRepository = {
      delete: jest.fn(),
    };

    documentProcessingService = {
      extractText: jest.fn().mockResolvedValue({
        text: 'Extracted sample text',
        format: 'pdf',
        characterCount: 21,
        pageCount: 1,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DocumentsService,
        {
          provide: getRepositoryToken(Document),
          useValue: documentRepository,
        },
        {
          provide: getRepositoryToken(Chunk),
          useValue: chunkRepository,
        },
        {
          provide: DocumentProcessingService,
          useValue: documentProcessingService,
        },
      ],
    }).compile();

    service = module.get<DocumentsService>(DocumentsService);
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
      expect(isSupportedDocumentFile('script.js', 'application/javascript')).toBe(
        false,
      );
    });
  });

  describe('createFromUpload', () => {
    it('saves document metadata and returns extracted text', async () => {
      const file: UploadedDocumentFile = {
        originalname: 'guide.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('pdf'),
      };

      const result = await service.createFromUpload(
        file,
        '22222222-2222-2222-2222-222222222222',
      );

      expect(documentRepository.create).toHaveBeenCalledWith({
        filename: 'guide.pdf',
        mimeType: 'application/pdf',
        sizeBytes: '1024',
        userId: '22222222-2222-2222-2222-222222222222',
        status: DocumentStatus.PROCESSING,
      });
      expect(documentProcessingService.extractText).toHaveBeenCalledWith(file);
      expect(result.document.status).toBe(DocumentStatus.UPLOADED);
      expect(result.extractedText).toBe('Extracted sample text');
      expect(result.format).toBe('pdf');
      expect(result.characterCount).toBe(21);
      expect(result.pageCount).toBe(1);
    });

    it('marks document as failed when text extraction throws', async () => {
      documentProcessingService.extractText.mockRejectedValueOnce(
        new BadRequestException('Failed to parse PDF file'),
      );
      const file: UploadedDocumentFile = {
        originalname: 'corrupt.pdf',
        mimetype: 'application/pdf',
        size: 128,
        buffer: Buffer.from('corrupt'),
      };

      await expect(service.createFromUpload(file)).rejects.toThrow(
        BadRequestException,
      );

      expect(documentRepository.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: DocumentStatus.FAILED }),
      );
    });

    it('throws BadRequestException when file is missing, empty, or unsupported', async () => {
      await expect(service.createFromUpload(undefined)).rejects.toThrow(
        BadRequestException,
      );

      await expect(
        service.createFromUpload({
          originalname: 'empty.txt',
          mimetype: 'text/plain',
          size: 0,
          buffer: Buffer.alloc(0),
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createFromUpload({
          originalname: 'bad.exe',
          mimetype: 'application/x-msdownload',
          size: 10,
          buffer: Buffer.from('x'),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('findAll and findOne', () => {
    it('returns documents filtered by userId when provided', async () => {
      const docs = [{ id: '1', filename: 'a.txt' } as Document];
      documentRepository.find.mockResolvedValue(docs);

      const result = await service.findAll('user-1');

      expect(documentRepository.find).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        order: { createdAt: 'DESC' },
      });
      expect(result).toEqual(docs);
    });

    it('throws NotFoundException when document does not exist', async () => {
      documentRepository.findOne.mockResolvedValue(null);

      await expect(service.findOne('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('updateStatus', () => {
    it('updates status for valid DocumentStatus', async () => {
      const existing = {
        id: 'doc-1',
        status: DocumentStatus.UPLOADED,
      } as Document;
      documentRepository.findOne.mockResolvedValue(existing);

      const updated = await service.updateStatus(
        'doc-1',
        DocumentStatus.PROCESSING,
      );

      expect(updated.status).toBe(DocumentStatus.PROCESSING);
      expect(documentRepository.save).toHaveBeenCalledWith(existing);
    });

    it('throws BadRequestException for invalid status', async () => {
      await expect(
        service.updateStatus('doc-1', 'invalid' as DocumentStatus),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('remove', () => {
    it('deletes related chunks and the document', async () => {
      const existing = { id: 'doc-1' } as Document;
      documentRepository.findOne.mockResolvedValue(existing);

      const result = await service.remove('doc-1');

      expect(chunkRepository.delete).toHaveBeenCalledWith({
        documentId: 'doc-1',
      });
      expect(documentRepository.delete).toHaveBeenCalledWith({ id: 'doc-1' });
      expect(result).toEqual({ deleted: true, id: 'doc-1' });
    });
  });
});
