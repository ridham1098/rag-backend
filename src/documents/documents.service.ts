import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { extname } from 'node:path';
import { Repository } from 'typeorm';
import { Chunk, Document, DocumentStatus } from '../entities';

export interface UploadedDocumentFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const ALLOWED_EXTENSION_MIMES: Record<string, readonly string[]> = {
  '.pdf': ['application/pdf'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  '.txt': ['text/plain'],
  '.csv': ['text/csv', 'application/csv', 'application/vnd.ms-excel'],
};

const ALLOWED_STATUSES = new Set<string>(Object.values(DocumentStatus));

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
export class DocumentsService {
  constructor(
    @InjectRepository(Document)
    private readonly documentRepository: Repository<Document>,
    @InjectRepository(Chunk)
    private readonly chunkRepository: Repository<Chunk>,
  ) {}

  /**
   * Saves uploaded document metadata into the `documents` table with `uploaded` status.
   */
  async createFromUpload(
    file: UploadedDocumentFile | undefined,
    userId?: string,
  ): Promise<Document> {
    if (!file) {
      throw new BadRequestException('File is required');
    }

    if (!isSupportedDocumentFile(file.originalname, file.mimetype)) {
      throw new BadRequestException(
        'Unsupported file type. Only PDF, DOCX, TXT, and CSV files are allowed.',
      );
    }

    const document = this.documentRepository.create({
      filename: file.originalname,
      mimeType: file.mimetype,
      sizeBytes: String(file.size),
      userId: userId ?? null,
      status: DocumentStatus.UPLOADED,
    });

    return this.documentRepository.save(document);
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
