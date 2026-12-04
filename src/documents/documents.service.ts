import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DocumentProcessingService,
  isSupportedDocumentFile,
  type SupportedDocumentFormat,
  type UploadedDocumentFile,
} from '../document-processing/document-processing.service';
import { Chunk, Document, DocumentStatus } from '../entities';

export { isSupportedDocumentFile, type UploadedDocumentFile };

export interface UploadDocumentResult {
  document: Document;
  extractedText: string;
  format: SupportedDocumentFormat;
  characterCount: number;
  pageCount?: number;
}

const ALLOWED_STATUSES = new Set<string>(Object.values(DocumentStatus));

@Injectable()
export class DocumentsService {
  constructor(
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,
    private readonly documentProcessingService: DocumentProcessingService,
  ) {}

  /**
   * Validates the uploaded file, persists document metadata, and extracts readable text.
   */
  async createFromUpload(
    file: UploadedDocumentFile | undefined,
    userId?: string,
  ): Promise<UploadDocumentResult> {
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

    const document = this.documentRepository.create({
      filename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: String(file.size),
      userId: userId ?? null,
      status: DocumentStatus.PROCESSING,
    });

    const savedDocument = await this.documentRepository.save(document);

    try {
      const extracted = await this.documentProcessingService.extractText(file);
      savedDocument.status = DocumentStatus.UPLOADED;
      const updatedDocument = await this.documentRepository.save(savedDocument);

      return {
        document: updatedDocument,
        extractedText: extracted.text,
        format: extracted.format,
        characterCount: extracted.characterCount,
        ...(extracted.pageCount !== undefined
          ? { pageCount: extracted.pageCount }
          : {}),
      };
    } catch (error) {
      savedDocument.status = DocumentStatus.FAILED;
      await this.documentRepository.save(savedDocument);
      throw error;
    }
  }

  /**
   * Returns all documents, optionally filtered by user ID, ordered newest first.
   */
  async findAll(userId?: string): Promise<Document[]> {
    return this.documentRepository.find({
      where: userId ? { userId } : {},
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Fetches a single document by ID or throws NotFoundException.
   */
  async findOne(id: string): Promise<Document> {
    const document = await this.documentRepository.findOne({ where: { id } });
    if (!document) {
      throw new NotFoundException(`Document with id "${id}" not found`);
    }
    return document;
  }

  /**
   * Updates a document's processing status (`uploaded`, `processing`, `completed`, `failed`).
   */
  async updateStatus(id: string, status: DocumentStatus): Promise<Document> {
    if (!ALLOWED_STATUSES.has(status)) {
      throw new BadRequestException(
        `Invalid status "${String(status)}". Allowed values: ${Object.values(DocumentStatus).join(', ')}`,
      );
    }

    const document = await this.findOne(id);
    document.status = status;
    return this.documentRepository.save(document);
  }

  /**
   * Deletes a document and its related chunks from PostgreSQL.
   */
  async remove(id: string): Promise<{ deleted: true; id: string }> {
    const document = await this.findOne(id);
    await this.chunkRepository.delete({ documentId: document.id });
    await this.documentRepository.delete({ id: document.id });
    return { deleted: true, id: document.id };
  }
}
