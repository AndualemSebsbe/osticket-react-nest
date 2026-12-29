import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { AdminGuard } from '../common/admin.guard';
import {
  KnowledgebaseService,
  type KbCannedInput,
  type KbCategoryInput,
  type KbFaqInput,
  type UploadedKbFile,
} from './knowledgebase.service';

function mapUploadedFiles(files: any[]): UploadedKbFile[] {
  return (files || []).map((file) => ({
    originalname: String(file.originalname || 'attachment'),
    mimetype: String(file.mimetype || 'application/octet-stream'),
    buffer: file.buffer as Buffer,
    size: Number(file.size ?? file.buffer?.length ?? 0),
  }));
}

function isInlinePreviewable(mimeType: string) {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  return (
    (mime.startsWith('image/') && mime !== 'image/svg+xml') ||
    mime === 'application/pdf' ||
    mime === 'text/plain' ||
    mime === 'text/csv'
  );
}

function sendAttachment(
  res: any,
  file: { filename: string; mimeType: string; size: number; buffer: Buffer },
  inline = false,
) {
  const safeName = file.filename.replace(/["\r\n]/g, '_');
  const mime = file.mimeType || 'application/octet-stream';
  const disposition = inline && isInlinePreviewable(mime) ? 'inline' : 'attachment';
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(file.buffer);
}

@Controller('admin/kb')
@UseGuards(AdminGuard)
export class KnowledgebaseController {
  constructor(
    @Inject(KnowledgebaseService) private readonly kb: KnowledgebaseService,
  ) {}

  @Get('options')
  getOptions() {
    return this.kb.getOptions();
  }

  // --- FAQs ---

  @Get('faqs')
  listFaqs(
    @Query('q') q?: string,
    @Query('categoryId') categoryId?: string,
    @Query('status') status?: string,
    @Query('topicId') topicId?: string,
  ) {
    return this.kb.listFaqs({ q, categoryId, status, topicId });
  }

  @Post('faqs/mass-action')
  massFaqAction(@Body() body: { action: string; ids: string[] }) {
    return this.kb.massFaqAction(String(body?.action || ''), body?.ids || []);
  }

  @Get('faqs/:id')
  getFaq(@Param('id') id: string) {
    return this.kb.getFaq(id);
  }

  @Post('faqs')
  createFaq(@Body() body: KbFaqInput) {
    return this.kb.createFaq(body || {});
  }

  @Put('faqs/:id')
  updateFaq(@Param('id') id: string, @Body() body: KbFaqInput) {
    return this.kb.updateFaq(id, body || {});
  }

  @Delete('faqs/:id')
  deleteFaq(@Param('id') id: string) {
    return this.kb.deleteFaq(id);
  }

  @Post('faqs/:id/attachments')
  @UseInterceptors(AnyFilesInterceptor({ limits: { files: 5, fileSize: 8 * 1024 * 1024 } }))
  uploadFaqAttachments(@Param('id') id: string, @UploadedFiles() files: any[]) {
    return this.kb.uploadFaqAttachments(id, mapUploadedFiles(files));
  }

  @Get('faqs/:id/attachments/:attachmentId')
  async downloadFaqAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Query('inline') inline: string | undefined,
    @Res() res: any,
  ) {
    const file = await this.kb.downloadFaqAttachment(id, attachmentId);
    sendAttachment(res, file, inline === '1' || inline === 'true');
  }

  @Delete('faqs/:id/attachments/:attachmentId')
  removeFaqAttachment(@Param('id') id: string, @Param('attachmentId') attachmentId: string) {
    return this.kb.removeFaqAttachment(id, attachmentId);
  }

  // --- Categories ---

  @Get('categories')
  listCategories(@Query('q') q?: string, @Query('visibility') visibility?: string) {
    return this.kb.listCategories({ q, visibility });
  }

  @Post('categories/mass-action')
  massCategoryAction(@Body() body: { action: string; ids: string[] }) {
    return this.kb.massCategoryAction(String(body?.action || ''), body?.ids || []);
  }

  @Get('categories/:id')
  getCategory(@Param('id') id: string) {
    return this.kb.getCategory(id);
  }

  @Post('categories')
  createCategory(@Body() body: KbCategoryInput) {
    return this.kb.createCategory(body || {});
  }

  @Put('categories/:id')
  updateCategory(@Param('id') id: string, @Body() body: KbCategoryInput) {
    return this.kb.updateCategory(id, body || {});
  }

  @Delete('categories/:id')
  deleteCategory(@Param('id') id: string) {
    return this.kb.deleteCategory(id);
  }

  // --- Canned Responses ---

  @Get('canned')
  listCanned(
    @Query('q') q?: string,
    @Query('deptId') deptId?: string,
    @Query('status') status?: string,
  ) {
    return this.kb.listCanned({ q, deptId, status });
  }

  @Post('canned/mass-action')
  massCannedAction(@Body() body: { action: string; ids: string[] }) {
    return this.kb.massCannedAction(String(body?.action || ''), body?.ids || []);
  }

  @Get('canned/:id')
  getCanned(@Param('id') id: string) {
    return this.kb.getCanned(id);
  }

  @Post('canned')
  createCanned(@Body() body: KbCannedInput) {
    return this.kb.createCanned(body || {});
  }

  @Put('canned/:id')
  updateCanned(@Param('id') id: string, @Body() body: KbCannedInput) {
    return this.kb.updateCanned(id, body || {});
  }

  @Delete('canned/:id')
  deleteCanned(@Param('id') id: string) {
    return this.kb.deleteCanned(id);
  }

  @Post('canned/:id/attachments')
  @UseInterceptors(AnyFilesInterceptor({ limits: { files: 5, fileSize: 8 * 1024 * 1024 } }))
  uploadCannedAttachments(@Param('id') id: string, @UploadedFiles() files: any[]) {
    return this.kb.uploadCannedAttachments(id, mapUploadedFiles(files));
  }

  @Get('canned/:id/attachments/:attachmentId')
  async downloadCannedAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Query('inline') inline: string | undefined,
    @Res() res: any,
  ) {
    const file = await this.kb.downloadCannedAttachment(id, attachmentId);
    sendAttachment(res, file, inline === '1' || inline === 'true');
  }

  @Delete('canned/:id/attachments/:attachmentId')
  removeCannedAttachment(@Param('id') id: string, @Param('attachmentId') attachmentId: string) {
    return this.kb.removeCannedAttachment(id, attachmentId);
  }
}
