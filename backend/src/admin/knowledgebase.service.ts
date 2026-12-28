import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';

export interface UploadedKbFile {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

export interface KbAttachmentDto {
  id: string;
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  signature: string | null;
  inline: boolean;
  created: string;
}

export interface KbFaqInput {
  categoryId?: string | number;
  ispublished?: number | boolean;
  question?: string;
  answer?: string;
  keywords?: string;
  notes?: string;
  topicIds?: Array<string | number>;
}

export interface KbCategoryInput {
  parentId?: string | number | null;
  ispublic?: number | boolean;
  name?: string;
  description?: string;
  notes?: string;
}

export interface KbCannedInput {
  deptId?: string | number | null;
  isenabled?: number | boolean;
  title?: string;
  response?: string;
  lang?: string;
  notes?: string;
}

const ATTACHMENT_TYPE_FAQ = 'F';
const ATTACHMENT_TYPE_CANNED = 'C';
const MAX_FILES_PER_UPLOAD = 5;
const MAX_FILE_SIZE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_BYTES = 15 * 1024 * 1024;
const CHUNK_SIZE_BYTES = 512 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg',
  'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip',
]);

function toBigInt(value: unknown, fallback = 0n): bigint {
  if (value === undefined || value === null || value === '' || value === '__none__') {
    return fallback;
  }
  try {
    return BigInt(String(value).trim());
  } catch {
    return fallback;
  }
}

function toNullableBigInt(value: unknown): bigint | null {
  if (value === undefined || value === null || value === '' || value === '__none__' || value === '0' || value === 0) {
    return null;
  }
  try {
    const parsed = BigInt(String(value).trim());
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

function parsePublishedStatus(value: unknown, fallback = 0): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const num = Number(value);
  if (num === 0 || num === 1 || num === 2) return num;
  return fallback;
}

function parseVisibility(value: unknown, fallback = 0): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const num = Number(value);
  if (num === 0 || num === 1 || num === 2) return num;
  return fallback;
}

function parseEnabled(value: unknown, fallback = 1): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const num = Number(value);
  if (num === 0 || num === 1) return num;
  return fallback;
}

function sanitizeFilename(raw: string): string {
  return String(raw || 'attachment')
    .replace(/[\\/\x00-\x1f\x7f]/g, '_')
    .slice(0, 255) || 'attachment';
}

function safeMimeType(raw?: string): string {
  if (raw && /^[\w.+-]+\/[\w.+-]+$/.test(raw)) return raw;
  return 'application/octet-stream';
}

@Injectable()
export class KnowledgebaseService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Shared options
  // ---------------------------------------------------------------------------

  async getOptions() {
    const [categories, topics, departments] = await Promise.all([
      this.prisma.faqCategory.findMany({
        orderBy: [{ name: 'asc' }, { category_id: 'asc' }],
      }),
      this.prisma.helpTopic.findMany({
        orderBy: [{ sort: 'asc' }, { topic: 'asc' }],
      }),
      this.prisma.department.findMany({
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      }),
    ]);

    return {
      categories: categories.map((c) => ({
        id: String(c.category_id),
        parentId: c.category_pid ? String(c.category_pid) : null,
        name: c.name || '',
        ispublic: Number(c.ispublic),
      })),
      topics: topics.map((t) => ({
        id: String(t.topic_id),
        parentId: t.topic_pid ? String(t.topic_pid) : null,
        name: t.topic,
        ispublic: Boolean(t.ispublic),
      })),
      departments: departments.map((d) => ({
        id: String(d.id),
        name: d.name,
        ispublic: Boolean(d.ispublic),
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // Attachment helpers (ost_attachment / ost_file / ost_file_chunk)
  // ---------------------------------------------------------------------------

  private async loadAttachmentsForObjects(
    objectType: string,
    objectIds: bigint[],
  ): Promise<Map<string, KbAttachmentDto[]>> {
    const map = new Map<string, KbAttachmentDto[]>();
    if (!objectIds.length) return map;

    const attachments = await this.prisma.attachment.findMany({
      where: {
        type: objectType,
        object_id: { in: objectIds },
      },
      orderBy: { id: 'asc' },
    });
    if (!attachments.length) return map;

    const fileIds = [...new Set(attachments.map((a) => a.file_id))];
    const files = await this.prisma.file.findMany({
      where: { id: { in: fileIds } },
    });
    const fileMap = new Map(files.map((f) => [String(f.id), f]));

    for (const att of attachments) {
      const file = fileMap.get(String(att.file_id));
      const key = String(att.object_id);
      const list = map.get(key) || [];
      list.push({
        id: String(att.id),
        fileId: String(att.file_id),
        name: att.name || file?.name || 'attachment',
        mimeType: file?.type || 'application/octet-stream',
        size: Number(file?.size ?? 0n),
        signature: file?.signature || null,
        inline: Boolean(att.inline),
        created: file?.created ? file.created.toISOString() : new Date().toISOString(),
      });
      map.set(key, list);
    }

    return map;
  }

  private async saveAttachments(
    objectType: string,
    objectId: bigint,
    uploads: UploadedKbFile[],
  ): Promise<KbAttachmentDto[]> {
    if (!uploads.length) {
      throw new BadRequestException('Please select at least one file to upload.');
    }
    if (uploads.length > MAX_FILES_PER_UPLOAD) {
      throw new BadRequestException(`You can upload up to ${MAX_FILES_PER_UPLOAD} files at a time.`);
    }

    let totalBytes = 0;
    for (const upload of uploads) {
      if (upload.size > MAX_FILE_SIZE_BYTES) {
        throw new BadRequestException(`"${upload.originalname}" exceeds the 8 MB per-file limit.`);
      }
      const filename = sanitizeFilename(upload.originalname);
      const ext = filename.includes('.') ? filename.split('.').pop()!.toLowerCase() : '';
      if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
        throw new BadRequestException(`Unsupported file type for "${filename}".`);
      }
      totalBytes += upload.size;
    }
    if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      throw new BadRequestException('Combined attachment size exceeds the 15 MB limit.');
    }

    const now = new Date();
    const created: KbAttachmentDto[] = [];

    await this.prisma.$transaction(async (tx) => {
      for (const upload of uploads) {
        const filename = sanitizeFilename(upload.originalname);
        const mimeType = safeMimeType(upload.mimetype);
        const signature = createHash('sha256').update(upload.buffer).digest('hex');
        const key = randomBytes(32).toString('hex');

        const file = await tx.file.create({
          data: {
            ft: objectType,
            bk: 'D',
            type: mimeType,
            size: BigInt(upload.size),
            key,
            signature,
            name: filename,
            created: now,
          },
        });

        const totalChunks = Math.max(1, Math.ceil(upload.buffer.length / CHUNK_SIZE_BYTES));
        for (let i = 0; i < totalChunks; i++) {
          const start = i * CHUNK_SIZE_BYTES;
          const end = Math.min(upload.buffer.length, start + CHUNK_SIZE_BYTES);
          const slice = upload.buffer.subarray(start, end);
          await tx.fileChunk.create({
            data: {
              file_id: file.id,
              chunk_id: i,
              filedata: Uint8Array.from(slice),
            },
          });
        }

        const att = await tx.attachment.create({
          data: {
            object_id: objectId,
            type: objectType,
            file_id: file.id,
            name: filename,
            inline: 0,
          },
        });

        created.push({
          id: String(att.id),
          fileId: String(file.id),
          name: filename,
          mimeType,
          size: Number(file.size),
          signature,
          inline: false,
          created: now.toISOString(),
        });
      }
    });

    return created;
  }

  private async deleteAttachmentsForObjects(tx: any, objectType: string, objectIds: bigint[]) {
    if (!objectIds.length) return;
    const attachments = await tx.attachment.findMany({
      where: {
        type: objectType,
        object_id: { in: objectIds },
      },
    });
    if (!attachments.length) return;

    await tx.attachment.deleteMany({
      where: {
        id: { in: attachments.map((a: any) => a.id) },
      },
    });

    const fileIds: bigint[] = [...new Set<bigint>(attachments.map((a: any) => a.file_id as bigint))];
    for (const fileId of fileIds) {
      const remaining = await tx.attachment.count({ where: { file_id: fileId } });
      if (remaining === 0) {
        await tx.fileChunk.deleteMany({ where: { file_id: fileId } });
        await tx.file.deleteMany({ where: { id: fileId } });
      }
    }
  }

  async downloadAttachment(objectType: string, objectIdRaw: string, attachmentIdRaw: string) {
    const objectId = toBigInt(objectIdRaw, -1n);
    const attachmentId = toBigInt(attachmentIdRaw, -1n);
    if (objectId <= 0n || attachmentId <= 0n) {
      throw new NotFoundException('Attachment not found.');
    }

    const attachment = await this.prisma.attachment.findFirst({
      where: {
        id: attachmentId,
        object_id: objectId,
        type: objectType,
      },
    });
    if (!attachment) {
      throw new NotFoundException('Attachment not found.');
    }

    const file = await this.prisma.file.findUnique({ where: { id: attachment.file_id } });
    if (!file) {
      throw new NotFoundException('Attachment file not found.');
    }

    const chunks = await this.prisma.fileChunk.findMany({
      where: { file_id: file.id },
      orderBy: { chunk_id: 'asc' },
    });
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c.filedata)));

    return {
      filename: attachment.name || file.name || 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: buffer.length,
      buffer,
    };
  }

  async removeAttachment(objectType: string, objectIdRaw: string, attachmentIdRaw: string) {
    const objectId = toBigInt(objectIdRaw, -1n);
    const attachmentId = toBigInt(attachmentIdRaw, -1n);
    if (objectId <= 0n || attachmentId <= 0n) {
      throw new NotFoundException('Attachment not found.');
    }

    await this.prisma.$transaction(async (tx) => {
      const attachment = await tx.attachment.findFirst({
        where: {
          id: attachmentId,
          object_id: objectId,
          type: objectType,
        },
      });
      if (!attachment) {
        throw new NotFoundException('Attachment not found.');
      }

      await tx.attachment.delete({ where: { id: attachment.id } });
      const remaining = await tx.attachment.count({ where: { file_id: attachment.file_id } });
      if (remaining === 0) {
        await tx.fileChunk.deleteMany({ where: { file_id: attachment.file_id } });
        await tx.file.deleteMany({ where: { id: attachment.file_id } });
      }
    });

    return { deleted: true, id: String(attachmentId) };
  }

  // ---------------------------------------------------------------------------
  // FAQs (ost_faq, ost_faq_topic, ost_help_topic)
  // ---------------------------------------------------------------------------

  private async hydrateFaqs(rows: any[]) {
    if (!rows.length) return [];
    const faqIds = rows.map((f) => f.faq_id as bigint);
    const categoryIds = [...new Set<bigint>(rows.map((f) => f.category_id as bigint).filter((id) => id > 0n))];

    const [categories, faqTopics, allTopics, attachmentsByFaq] = await Promise.all([
      categoryIds.length
        ? this.prisma.faqCategory.findMany({ where: { category_id: { in: categoryIds } } })
        : Promise.resolve([]),
      this.prisma.faqTopic.findMany({ where: { faq_id: { in: faqIds } } }),
      this.prisma.helpTopic.findMany(),
      this.loadAttachmentsForObjects(ATTACHMENT_TYPE_FAQ, faqIds),
    ]);

    const categoryMap = new Map<string, string>(
      categories.map((c) => [String(c.category_id), c.name || ''] as const),
    );
    const topicMap = new Map<string, string>(
      allTopics.map((t) => [String(t.topic_id), t.topic] as const),
    );
    const topicsByFaq = new Map<string, Array<{ id: string; name: string }>>();

    for (const ft of faqTopics) {
      const faqKey = String(ft.faq_id);
      const topicId = String(ft.topic_id);
      const list = topicsByFaq.get(faqKey) || [];
      list.push({ id: topicId, name: topicMap.get(topicId) || `Topic #${topicId}` });
      topicsByFaq.set(faqKey, list);
    }

    return rows.map((f) => {
      const id = String(f.faq_id);
      const topics = topicsByFaq.get(id) || [];
      const attachments = attachmentsByFaq.get(id) || [];
      return {
        id,
        categoryId: String(f.category_id),
        categoryName: categoryMap.get(String(f.category_id)) || 'Uncategorized',
        ispublished: Number(f.ispublished),
        published: Number(f.ispublished) > 0,
        question: f.question || '',
        answer: f.answer || '',
        keywords: f.keywords || '',
        notes: f.notes || '',
        topicIds: topics.map((t) => t.id),
        topics,
        attachments,
        attachmentCount: attachments.length,
        created: f.created.toISOString(),
        updated: f.updated.toISOString(),
      };
    });
  }

  async listFaqs(query: { q?: string; categoryId?: string; status?: string; topicId?: string }) {
    const where: any = {};

    if (query.categoryId && query.categoryId !== 'all') {
      const catId = toBigInt(query.categoryId, -1n);
      if (catId >= 0n) where.category_id = catId;
    }

    if (query.status !== undefined && query.status !== '' && query.status !== 'all') {
      const st = Number(query.status);
      if (st === 0 || st === 1 || st === 2) {
        where.ispublished = st;
      }
    }

    if (query.topicId && query.topicId !== 'all') {
      const topicId = toBigInt(query.topicId, -1n);
      if (topicId > 0n) {
        const links = await this.prisma.faqTopic.findMany({
          where: { topic_id: topicId },
          select: { faq_id: true },
        });
        where.faq_id = { in: links.map((l) => l.faq_id) };
      }
    }

    const q = String(query.q || '').trim();
    if (q) {
      where.OR = [
        { question: { contains: q, mode: 'insensitive' } },
        { answer: { contains: q, mode: 'insensitive' } },
        { keywords: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.faq.findMany({
      where,
      orderBy: [{ updated: 'desc' }, { faq_id: 'desc' }],
    });

    const faqs = await this.hydrateFaqs(rows);
    return { faqs };
  }

  async getFaq(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('FAQ not found.');
    const row = await this.prisma.faq.findUnique({ where: { faq_id: id } });
    if (!row) throw new NotFoundException('FAQ not found.');
    const [faq] = await this.hydrateFaqs([row]);
    return { faq };
  }

  async createFaq(input: KbFaqInput) {
    const question = String(input.question || '').trim();
    const answer = String(input.answer || '').trim();
    const categoryId = toBigInt(input.categoryId, 0n);
    if (!question) throw new BadRequestException('Question is required.');
    if (!answer) throw new BadRequestException('Answer is required.');
    if (categoryId <= 0n) throw new BadRequestException('Please select a category.');

    const category = await this.prisma.faqCategory.findUnique({ where: { category_id: categoryId } });
    if (!category) throw new BadRequestException('Selected category does not exist.');

    const topicIds = [...new Set((input.topicIds || []).map((t) => toBigInt(t, -1n)).filter((t) => t > 0n))];
    const now = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const faq = await tx.faq.create({
        data: {
          category_id: categoryId,
          ispublished: parsePublishedStatus(input.ispublished, 1),
          question: question.slice(0, 255),
          answer,
          keywords: input.keywords ? String(input.keywords).trim().slice(0, 255) : null,
          notes: input.notes ? String(input.notes).trim() : null,
          created: now,
          updated: now,
        },
      });

      if (topicIds.length) {
        const validTopics = await tx.helpTopic.findMany({
          where: { topic_id: { in: topicIds } },
          select: { topic_id: true },
        });
        if (validTopics.length) {
          await tx.faqTopic.createMany({
            data: validTopics.map((t) => ({ faq_id: faq.faq_id, topic_id: t.topic_id })),
            skipDuplicates: true,
          });
        }
      }

      return faq;
    });

    const [faq] = await this.hydrateFaqs([created]);
    return { faq };
  }

  async updateFaq(idRaw: string, input: KbFaqInput) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('FAQ not found.');

    const existing = await this.prisma.faq.findUnique({ where: { faq_id: id } });
    if (!existing) throw new NotFoundException('FAQ not found.');

    const question = input.question !== undefined ? String(input.question).trim() : existing.question;
    const answer = input.answer !== undefined ? String(input.answer).trim() : existing.answer;
    const categoryId = input.categoryId !== undefined ? toBigInt(input.categoryId, 0n) : existing.category_id;

    if (!question) throw new BadRequestException('Question is required.');
    if (!answer) throw new BadRequestException('Answer is required.');
    if (categoryId <= 0n) throw new BadRequestException('Please select a category.');

    const category = await this.prisma.faqCategory.findUnique({ where: { category_id: categoryId } });
    if (!category) throw new BadRequestException('Selected category does not exist.');

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      const faq = await tx.faq.update({
        where: { faq_id: id },
        data: {
          category_id: categoryId,
          ispublished: input.ispublished !== undefined
            ? parsePublishedStatus(input.ispublished, existing.ispublished)
            : existing.ispublished,
          question: question.slice(0, 255),
          answer,
          keywords: input.keywords !== undefined
            ? (String(input.keywords).trim() ? String(input.keywords).trim().slice(0, 255) : null)
            : existing.keywords,
          notes: input.notes !== undefined
            ? (String(input.notes).trim() || null)
            : existing.notes,
          updated: now,
        },
      });

      if (input.topicIds !== undefined) {
        await tx.faqTopic.deleteMany({ where: { faq_id: id } });
        const topicIds = [...new Set(input.topicIds.map((t) => toBigInt(t, -1n)).filter((t) => t > 0n))];
        if (topicIds.length) {
          const validTopics = await tx.helpTopic.findMany({
            where: { topic_id: { in: topicIds } },
            select: { topic_id: true },
          });
          if (validTopics.length) {
            await tx.faqTopic.createMany({
              data: validTopics.map((t) => ({ faq_id: id, topic_id: t.topic_id })),
              skipDuplicates: true,
            });
          }
        }
      }

      return faq;
    });

    const [faq] = await this.hydrateFaqs([updated]);
    return { faq };
  }

  async deleteFaq(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('FAQ not found.');

    const existing = await this.prisma.faq.findUnique({ where: { faq_id: id } });
    if (!existing) throw new NotFoundException('FAQ not found.');

    await this.prisma.$transaction(async (tx) => {
      await tx.faqTopic.deleteMany({ where: { faq_id: id } });
      await this.deleteAttachmentsForObjects(tx, ATTACHMENT_TYPE_FAQ, [id]);
      await tx.faq.delete({ where: { faq_id: id } });
    });

    return { deleted: true, id: String(id) };
  }

  async massFaqAction(action: string, idsRaw: string[]) {
    const ids = [...new Set((idsRaw || []).map((v) => toBigInt(v, -1n)).filter((v) => v > 0n))];
    if (!ids.length) throw new BadRequestException('Select at least one FAQ.');

    const now = new Date();
    switch (action) {
      case 'publish':
        await this.prisma.faq.updateMany({ where: { faq_id: { in: ids } }, data: { ispublished: 1, updated: now } });
        return { updated: ids.length, action };
      case 'feature':
        await this.prisma.faq.updateMany({ where: { faq_id: { in: ids } }, data: { ispublished: 2, updated: now } });
        return { updated: ids.length, action };
      case 'unpublish':
        await this.prisma.faq.updateMany({ where: { faq_id: { in: ids } }, data: { ispublished: 0, updated: now } });
        return { updated: ids.length, action };
      case 'delete':
        await this.prisma.$transaction(async (tx) => {
          await tx.faqTopic.deleteMany({ where: { faq_id: { in: ids } } });
          await this.deleteAttachmentsForObjects(tx, ATTACHMENT_TYPE_FAQ, ids);
          await tx.faq.deleteMany({ where: { faq_id: { in: ids } } });
        });
        return { deleted: ids.length, action };
      default:
        throw new BadRequestException('Unknown FAQ action.');
    }
  }

  async uploadFaqAttachments(faqIdRaw: string, uploads: UploadedKbFile[]) {
    const faqId = toBigInt(faqIdRaw, -1n);
    if (faqId <= 0n) throw new NotFoundException('FAQ not found.');
    const exists = await this.prisma.faq.findUnique({ where: { faq_id: faqId } });
    if (!exists) throw new NotFoundException('FAQ not found.');
    const attachments = await this.saveAttachments(ATTACHMENT_TYPE_FAQ, faqId, uploads);
    return { attachments };
  }

  async downloadFaqAttachment(faqId: string, attachmentId: string) {
    return this.downloadAttachment(ATTACHMENT_TYPE_FAQ, faqId, attachmentId);
  }

  async removeFaqAttachment(faqId: string, attachmentId: string) {
    return this.removeAttachment(ATTACHMENT_TYPE_FAQ, faqId, attachmentId);
  }

  // ---------------------------------------------------------------------------
  // Categories (ost_faq_category, ost_faq)
  // ---------------------------------------------------------------------------

  async listCategories(query: { q?: string; visibility?: string }) {
    const where: any = {};

    if (query.visibility !== undefined && query.visibility !== '' && query.visibility !== 'all') {
      const vis = Number(query.visibility);
      if (vis === 0 || vis === 1 || vis === 2) {
        where.ispublic = vis;
      }
    }

    const q = String(query.q || '').trim();
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [rows, allFaqs, allCategories] = await Promise.all([
      this.prisma.faqCategory.findMany({
        where,
        orderBy: [{ name: 'asc' }, { category_id: 'asc' }],
      }),
      this.prisma.faq.findMany({
        select: { category_id: true, ispublished: true },
      }),
      this.prisma.faqCategory.findMany({
        select: { category_id: true, category_pid: true, name: true },
      }),
    ]);

    const nameMap = new Map(allCategories.map((c) => [String(c.category_id), c.name || '']));
    const childCounts = new Map<string, number>();
    for (const c of allCategories) {
      if (c.category_pid) {
        const pid = String(c.category_pid);
        childCounts.set(pid, (childCounts.get(pid) || 0) + 1);
      }
    }

    const faqCounts = new Map<string, { total: number; published: number }>();
    for (const f of allFaqs) {
      const cid = String(f.category_id);
      const entry = faqCounts.get(cid) || { total: 0, published: 0 };
      entry.total += 1;
      if (Number(f.ispublished) > 0) entry.published += 1;
      faqCounts.set(cid, entry);
    }

    const categories = rows.map((c) => {
      const id = String(c.category_id);
      const pid = c.category_pid ? String(c.category_pid) : null;
      const counts = faqCounts.get(id) || { total: 0, published: 0 };
      return {
        id,
        parentId: pid,
        parentName: pid ? nameMap.get(pid) || '' : '',
        ispublic: Number(c.ispublic),
        published: Number(c.ispublic) > 0,
        name: c.name || '',
        description: c.description || '',
        notes: c.notes || '',
        faqCount: counts.total,
        publishedFaqCount: counts.published,
        childCount: childCounts.get(id) || 0,
        created: c.created.toISOString(),
        updated: c.updated.toISOString(),
      };
    });

    return { categories };
  }

  async getCategory(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Category not found.');
    const row = await this.prisma.faqCategory.findUnique({ where: { category_id: id } });
    if (!row) throw new NotFoundException('Category not found.');
    const { categories } = await this.listCategories({});
    const category = categories.find((c) => c.id === String(id));
    if (!category) throw new NotFoundException('Category not found.');
    return { category };
  }

  async createCategory(input: KbCategoryInput) {
    const name = String(input.name || '').trim();
    const description = String(input.description || '').trim();
    if (!name) throw new BadRequestException('Category name is required.');
    if (!description) throw new BadRequestException('Category description is required.');

    const parentId = toNullableBigInt(input.parentId);
    if (parentId !== null) {
      const parent = await this.prisma.faqCategory.findUnique({ where: { category_id: parentId } });
      if (!parent) throw new BadRequestException('Selected parent category does not exist.');
    }

    const now = new Date();
    const created = await this.prisma.faqCategory.create({
      data: {
        category_pid: parentId,
        ispublic: parseVisibility(input.ispublic, 1),
        name: name.slice(0, 125),
        description,
        notes: input.notes ? String(input.notes).trim().slice(0, 255) : '',
        created: now,
        updated: now,
      },
    });

    return this.getCategory(String(created.category_id));
  }

  async updateCategory(idRaw: string, input: KbCategoryInput) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Category not found.');

    const existing = await this.prisma.faqCategory.findUnique({ where: { category_id: id } });
    if (!existing) throw new NotFoundException('Category not found.');

    const name = input.name !== undefined ? String(input.name).trim() : (existing.name || '');
    const description = input.description !== undefined ? String(input.description).trim() : existing.description;
    if (!name) throw new BadRequestException('Category name is required.');
    if (!description) throw new BadRequestException('Category description is required.');

    let parentId = existing.category_pid;
    if (input.parentId !== undefined) {
      parentId = toNullableBigInt(input.parentId);
      if (parentId === id) {
        throw new BadRequestException('A category cannot be its own parent.');
      }
      if (parentId !== null) {
        const parent = await this.prisma.faqCategory.findUnique({ where: { category_id: parentId } });
        if (!parent) throw new BadRequestException('Selected parent category does not exist.');
      }
    }

    await this.prisma.faqCategory.update({
      where: { category_id: id },
      data: {
        category_pid: parentId,
        ispublic: input.ispublic !== undefined ? parseVisibility(input.ispublic, existing.ispublic) : existing.ispublic,
        name: name.slice(0, 125),
        description,
        notes: input.notes !== undefined ? String(input.notes).trim().slice(0, 255) : existing.notes,
        updated: new Date(),
      },
    });

    return this.getCategory(String(id));
  }

  async deleteCategory(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Category not found.');

    const existing = await this.prisma.faqCategory.findUnique({ where: { category_id: id } });
    if (!existing) throw new NotFoundException('Category not found.');

    const [faqCount, childCount] = await Promise.all([
      this.prisma.faq.count({ where: { category_id: id } }),
      this.prisma.faqCategory.count({ where: { category_pid: id } }),
    ]);

    if (faqCount > 0) {
      throw new ConflictException(
        `Cannot delete "${existing.name}" because it contains ${faqCount} FAQ article${faqCount === 1 ? '' : 's'}. Move or delete them first.`,
      );
    }
    if (childCount > 0) {
      throw new ConflictException(
        `Cannot delete "${existing.name}" because it has ${childCount} child categor${childCount === 1 ? 'y' : 'ies'}. Move or delete them first.`,
      );
    }

    await this.prisma.faqCategory.delete({ where: { category_id: id } });
    return { deleted: true, id: String(id) };
  }

  async massCategoryAction(action: string, idsRaw: string[]) {
    const ids = [...new Set((idsRaw || []).map((v) => toBigInt(v, -1n)).filter((v) => v > 0n))];
    if (!ids.length) throw new BadRequestException('Select at least one category.');

    const now = new Date();
    switch (action) {
      case 'public':
        await this.prisma.faqCategory.updateMany({ where: { category_id: { in: ids } }, data: { ispublic: 1, updated: now } });
        return { updated: ids.length, action };
      case 'feature':
        await this.prisma.faqCategory.updateMany({ where: { category_id: { in: ids } }, data: { ispublic: 2, updated: now } });
        return { updated: ids.length, action };
      case 'private':
        await this.prisma.faqCategory.updateMany({ where: { category_id: { in: ids } }, data: { ispublic: 0, updated: now } });
        return { updated: ids.length, action };
      case 'delete': {
        for (const id of ids) {
          await this.deleteCategory(String(id));
        }
        return { deleted: ids.length, action };
      }
      default:
        throw new BadRequestException('Unknown category action.');
    }
  }

  // ---------------------------------------------------------------------------
  // Canned Responses (ost_canned_response, ost_department)
  // ---------------------------------------------------------------------------

  private async hydrateCanned(rows: any[]) {
    if (!rows.length) return [];
    const cannedIds = rows.map((r) => r.canned_id as bigint);
    const deptIds = [...new Set<bigint>(rows.map((r) => r.dept_id as bigint).filter((id) => id > 0n))];

    const [departments, attachmentsByCanned] = await Promise.all([
      deptIds.length
        ? this.prisma.department.findMany({ where: { id: { in: deptIds } } })
        : Promise.resolve([]),
      this.loadAttachmentsForObjects(ATTACHMENT_TYPE_CANNED, cannedIds),
    ]);

    const deptMap = new Map<string, string>(
      departments.map((d) => [String(d.id), d.name] as const),
    );

    return rows.map((r) => {
      const id = String(r.canned_id);
      const deptId = String(r.dept_id);
      const attachments = attachmentsByCanned.get(id) || [];
      return {
        id,
        deptId,
        departmentName: r.dept_id > 0n ? (deptMap.get(deptId) || `Department #${deptId}`) : 'All departments',
        isenabled: Number(r.isenabled),
        enabled: Number(r.isenabled) === 1,
        title: r.title || '',
        response: r.response || '',
        lang: r.lang || 'en_US',
        notes: r.notes || '',
        attachments,
        attachmentCount: attachments.length,
        created: r.created.toISOString(),
        updated: r.updated.toISOString(),
      };
    });
  }

  async listCanned(query: { q?: string; deptId?: string; status?: string }) {
    const where: any = {};

    if (query.deptId !== undefined && query.deptId !== '' && query.deptId !== 'all') {
      where.dept_id = toBigInt(query.deptId, 0n);
    }

    if (query.status !== undefined && query.status !== '' && query.status !== 'all') {
      const st = Number(query.status);
      if (st === 0 || st === 1) where.isenabled = st;
    }

    const q = String(query.q || '').trim();
    if (q) {
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { response: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.cannedResponse.findMany({
      where,
      orderBy: [{ title: 'asc' }, { canned_id: 'desc' }],
    });

    const canned = await this.hydrateCanned(rows);
    return { canned };
  }

  async getCanned(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Canned response not found.');
    const row = await this.prisma.cannedResponse.findUnique({ where: { canned_id: id } });
    if (!row) throw new NotFoundException('Canned response not found.');
    const [canned] = await this.hydrateCanned([row]);
    return { canned };
  }

  async createCanned(input: KbCannedInput) {
    const title = String(input.title || '').trim();
    const response = String(input.response || '').trim();
    if (!title) throw new BadRequestException('Title is required.');
    if (!response) throw new BadRequestException('Response text is required.');

    const deptId = toBigInt(input.deptId, 0n);
    if (deptId > 0n) {
      const dept = await this.prisma.department.findUnique({ where: { id: deptId } });
      if (!dept) throw new BadRequestException('Selected department does not exist.');
    }

    const now = new Date();
    const created = await this.prisma.cannedResponse.create({
      data: {
        dept_id: deptId,
        isenabled: parseEnabled(input.isenabled, 1),
        title: title.slice(0, 255),
        response,
        lang: input.lang ? String(input.lang).trim().slice(0, 16) : 'en_US',
        notes: input.notes ? String(input.notes).trim() : null,
        created: now,
        updated: now,
      },
    });

    const [canned] = await this.hydrateCanned([created]);
    return { canned };
  }

  async updateCanned(idRaw: string, input: KbCannedInput) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Canned response not found.');

    const existing = await this.prisma.cannedResponse.findUnique({ where: { canned_id: id } });
    if (!existing) throw new NotFoundException('Canned response not found.');

    const title = input.title !== undefined ? String(input.title).trim() : existing.title;
    const response = input.response !== undefined ? String(input.response).trim() : existing.response;
    if (!title) throw new BadRequestException('Title is required.');
    if (!response) throw new BadRequestException('Response text is required.');

    const deptId = input.deptId !== undefined ? toBigInt(input.deptId, 0n) : existing.dept_id;
    if (deptId > 0n) {
      const dept = await this.prisma.department.findUnique({ where: { id: deptId } });
      if (!dept) throw new BadRequestException('Selected department does not exist.');
    }

    const updated = await this.prisma.cannedResponse.update({
      where: { canned_id: id },
      data: {
        dept_id: deptId,
        isenabled: input.isenabled !== undefined ? parseEnabled(input.isenabled, existing.isenabled) : existing.isenabled,
        title: title.slice(0, 255),
        response,
        lang: input.lang !== undefined ? (String(input.lang).trim().slice(0, 16) || 'en_US') : existing.lang,
        notes: input.notes !== undefined ? (String(input.notes).trim() || null) : existing.notes,
        updated: new Date(),
      },
    });

    const [canned] = await this.hydrateCanned([updated]);
    return { canned };
  }

  async deleteCanned(idRaw: string) {
    const id = toBigInt(idRaw, -1n);
    if (id <= 0n) throw new NotFoundException('Canned response not found.');

    const existing = await this.prisma.cannedResponse.findUnique({ where: { canned_id: id } });
    if (!existing) throw new NotFoundException('Canned response not found.');

    await this.prisma.$transaction(async (tx) => {
      await this.deleteAttachmentsForObjects(tx, ATTACHMENT_TYPE_CANNED, [id]);
      await tx.cannedResponse.delete({ where: { canned_id: id } });
    });

    return { deleted: true, id: String(id) };
  }

  async massCannedAction(action: string, idsRaw: string[]) {
    const ids = [...new Set((idsRaw || []).map((v) => toBigInt(v, -1n)).filter((v) => v > 0n))];
    if (!ids.length) throw new BadRequestException('Select at least one canned response.');

    const now = new Date();
    switch (action) {
      case 'enable':
        await this.prisma.cannedResponse.updateMany({ where: { canned_id: { in: ids } }, data: { isenabled: 1, updated: now } });
        return { updated: ids.length, action };
      case 'disable':
        await this.prisma.cannedResponse.updateMany({ where: { canned_id: { in: ids } }, data: { isenabled: 0, updated: now } });
        return { updated: ids.length, action };
      case 'delete':
        await this.prisma.$transaction(async (tx) => {
          await this.deleteAttachmentsForObjects(tx, ATTACHMENT_TYPE_CANNED, ids);
          await tx.cannedResponse.deleteMany({ where: { canned_id: { in: ids } } });
        });
        return { deleted: ids.length, action };
      default:
        throw new BadRequestException('Unknown canned response action.');
    }
  }

  async uploadCannedAttachments(cannedIdRaw: string, uploads: UploadedKbFile[]) {
    const cannedId = toBigInt(cannedIdRaw, -1n);
    if (cannedId <= 0n) throw new NotFoundException('Canned response not found.');
    const exists = await this.prisma.cannedResponse.findUnique({ where: { canned_id: cannedId } });
    if (!exists) throw new NotFoundException('Canned response not found.');
    const attachments = await this.saveAttachments(ATTACHMENT_TYPE_CANNED, cannedId, uploads);
    return { attachments };
  }

  async downloadCannedAttachment(cannedId: string, attachmentId: string) {
    return this.downloadAttachment(ATTACHMENT_TYPE_CANNED, cannedId, attachmentId);
  }

  async removeCannedAttachment(cannedId: string, attachmentId: string) {
    return this.removeAttachment(ATTACHMENT_TYPE_CANNED, cannedId, attachmentId);
  }
}
