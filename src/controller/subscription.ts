import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type {
  ChangeSubscriptionPlanInput,
  CreatePaymentInput,
  CreateSubscriptionInput,
  CurrentUser,
  RejectSubscriptionInput,
} from '../entities/subscription';
import type { SubscriptionStatus, UserRole } from '../enum';
import { SubscriptionService } from '../service/subscription';
import { S3Service } from '../utils/s3Utils';
import type { UploadableFile } from '../utils/s3Utils';

const DEFAULT_TEMP_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEFAULT_TEMP_ADMIN_ID = '00000000-0000-4000-8000-000000000999';
const DEFAULT_TEMP_ROLE: UserRole = 'MECHANIC';

@Controller('subscriptions')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Post()
  create(
    @Body() body: CreateSubscriptionInput,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    return this.subscriptionService.createSubscription(
      toCurrentUser(userId, userRole),
      body,
      publishableKey,
    );
  }

  @Patch(':subscriptionId/plan')
  changePlan(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ChangeSubscriptionPlanInput,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    return this.subscriptionService.changeSubscriptionPlan(
      toCurrentUser(userId, userRole),
      subscriptionId,
      body,
      publishableKey,
    );
  }

  @Get('me')
  findCurrent(
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    return this.subscriptionService.getCurrentSubscription(
      toCurrentUser(userId, userRole),
    );
  }
}

@Controller('payments')
export class PaymentController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly s3Service: S3Service,
  ) {}

  @Post()
  @UseInterceptors(FileInterceptor('receipt'))
  async submit(
    @Body() body: CreatePaymentInput,
    @UploadedFile() receipt?: UploadableFile,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const uploadedReceipt = receipt
      ? await this.s3Service.uploadPaymentReceipt(receipt)
      : undefined;

    return this.subscriptionService.submitPayment(
      toCurrentUser(userId, userRole),
      {
        ...body,
        ...uploadedReceipt,
        amount: toOptionalNumber(body.amount),
      },
      publishableKey,
    );
  }

  @Get(':paymentId')
  findPayment(
    @Param('paymentId') paymentId: string,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    return this.subscriptionService.getPayment(
      toCurrentUser(userId, userRole),
      paymentId,
    );
  }
}

function toOptionalNumber(
  value: number | string | undefined,
): number | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }

  return Number(value);
}

@Controller('admin/subscriptions')
export class AdminSubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  findByStatus(@Query('status') status?: SubscriptionStatus) {
    return this.subscriptionService.listAdminSubscriptions(status);
  }

  @Get(':subscriptionId')
  findDetail(
    @Param('subscriptionId') subscriptionId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    return this.subscriptionService.getAdminSubscriptionDetail(
      subscriptionId,
      publishableKey,
    );
  }

  @Post(':subscriptionId/approve')
  approve(
    @Param('subscriptionId') subscriptionId: string,
    @Headers('x-admin-id') adminId?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    return this.subscriptionService.approveSubscription(
      adminId ?? DEFAULT_TEMP_ADMIN_ID,
      subscriptionId,
      publishableKey,
    );
  }

  @Post(':subscriptionId/reject')
  reject(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: RejectSubscriptionInput,
    @Headers('x-admin-id') adminId?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    return this.subscriptionService.rejectSubscription(
      adminId ?? DEFAULT_TEMP_ADMIN_ID,
      subscriptionId,
      body,
      publishableKey,
    );
  }
}

function toCurrentUser(userId?: string, userRole?: string): CurrentUser {
  return {
    id: userId ?? DEFAULT_TEMP_USER_ID,
    role: toUserRole(userRole),
  };
}

function toUserRole(value?: string): UserRole {
  const normalized = value?.trim().toUpperCase();

  if (normalized === 'GARAGE' || normalized === 'MECHANIC') {
    return normalized;
  }

  if (normalized === 'CUSTOM' || normalized === 'CUSTOMER') {
    return 'CUSTOM';
  }

  if (normalized === 'SHOP') {
    return 'GARAGE';
  }

  return DEFAULT_TEMP_ROLE;
}
