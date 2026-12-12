import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { CreateExpenseDto, ExpenseQueryDto, ExpenseSummaryQueryDto, UpdateExpenseDto } from './dto/expense.dto';
import { ExpenseService } from './expense.service';

@ApiBearerAuth()
@ApiTags('expenses')
@Controller('expenses')
export class ExpenseController {
  constructor(private readonly service: ExpenseService) {}

  @Post()
  @Permissions(buildPermissionKey('Expense', 'create'))
  create(@Body() dto: CreateExpenseDto, @Req() request: any) {
    return this.service.create(dto, request?.user?.email || 'system');
  }

  @Get()
  @Permissions(buildPermissionKey('Expense', 'read'))
  findAll(@Query() query: ExpenseQueryDto) {
    return this.service.findAll(query);
  }

  @Get('summary')
  @Permissions(buildPermissionKey('Expense', 'read'))
  summary(@Query() query: ExpenseSummaryQueryDto) {
    return this.service.summary(query);
  }

  /** What the form offers: accounts, petty cash boxes and shops, by name only, so keying in expenses needs no accounting permissions. */
  @Get('options')
  @Permissions(buildPermissionKey('Expense', 'read'))
  options() {
    return this.service.options();
  }

  @Patch(':id')
  @Permissions(buildPermissionKey('Expense', 'update'))
  update(@Param('id') id: string, @Body() dto: UpdateExpenseDto, @Req() request: any) {
    return this.service.update(id, dto, request?.user?.email || 'system');
  }

  @Delete(':id')
  @Permissions(buildPermissionKey('Expense', 'delete'))
  remove(@Param('id') id: string, @Req() request: any) {
    return this.service.remove(id, request?.user?.email || 'system');
  }
}
