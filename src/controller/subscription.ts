import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import type {
  CreateSubscriptionInput,
  UpdateSubscriptionInput,
} from '../domain/entities/subscription';
import { SubscriptionService } from '../service/subscription';

@Controller('subscriptions')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Post()
  create(@Body() body: CreateSubscriptionInput) {
    return this.subscriptionService.create(body);
  }

  @Get()
  findAll() {
    return this.subscriptionService.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.subscriptionService.findOne(id);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: UpdateSubscriptionInput) {
    return this.subscriptionService.update(id, body);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.subscriptionService.remove(id);
  }
}
