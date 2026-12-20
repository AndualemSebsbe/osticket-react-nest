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
import { FiltersService, type FilterInput } from './filters.service';

@Controller('admin/filters')
@UseGuards(AdminGuard)
export class FiltersController {
  constructor(
    @Inject(FiltersService) private readonly filtersService: FiltersService,
  ) {}

  @Get()
  async list() {
    return this.filtersService.list();
  }

  @Get('options')
  async options() {
    return this.filtersService.getOptions();
  }

  @Post('mass-action')
  async massAction(@Body() body: { action: string; ids: Array<string | number> }) {
    return this.filtersService.massAction(String(body.action || ''), body.ids || []);
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    return this.filtersService.get(id);
  }

  @Post()
  async create(@Body() body: FilterInput) {
    return this.filtersService.create(body);
  }

  @Put(':id')
  async update(@Param('id') id: string, @Body() body: FilterInput) {
    return this.filtersService.update(id, body);
  }

  @Delete(':id')
  async remove(@Param('id') id: string) {
    return this.filtersService.remove(id);
  }
}
