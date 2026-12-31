import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { QueuesService, type QueueInput } from './queues.service';

@Controller('admin/queues')
@UseGuards(AdminGuard)
export class QueuesController {
  constructor(@Inject(QueuesService) private readonly queuesService: QueuesService) {}

  @Get('options')
  async options() {
    return this.queuesService.options();
  }

  @Get()
  async list() {
    return this.queuesService.list();
  }

  @Post('mass-action')
  async massAction(@Body() body: { action?: string; ids?: Array<string | number> }) {
    return this.queuesService.massAction(String(body?.action || ''), body?.ids || []);
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return this.queuesService.get(id);
  }

  @Post()
  async create(@Body() body: QueueInput) {
    return this.queuesService.create(body || {});
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: QueueInput) {
    return this.queuesService.update(id, body || {});
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    return this.queuesService.remove(id);
  }
}
