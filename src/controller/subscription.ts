import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { successResponse } from '../utils/responseUtils';
import type {
  ApproveSubscriptionInput,
  ChangeSubscriptionPlanInput,
  CreateSubscriptionInput,
  CurrentUser,
  RejectSubscriptionInput,
} from '../entities/subscription';
import type { SubscriptionStatus, UserRole } from '../enum';
import { SubscriptionService } from '../service/subscription';
import { AuthUser } from '../graphql/context/authUserContext';

const DEFAULT_TEMP_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEFAULT_TEMP_ADMIN_ID = '00000000-0000-4000-8000-000000000999';
const DEFAULT_TEMP_ROLE: UserRole = 'MECHANIC';

const USER_ROLE_HEADER = {
  name: 'x-user-role',
  required: false,
  description: 'GARAGE | MECHANIC | CUSTOM (defaults to MECHANIC if omitted)',
};
const PUBLISHABLE_KEY_HEADER = {
  name: 'x-publishable-api-key',
  required: false,
  description:
    'Medusa store publishable key (falls back to MEDUSA_PUBLISHABLE_API_KEY env var)',
};
const AUTHORIZATION_HEADER = {
  name: 'authorization',
  required: true,
  description:
    "Bearer access token. The caller's userId/role are resolved from the user service and cannot be supplied directly.",
};

@ApiTags('plans')
@Controller('plans')
export class PlanController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  @ApiOperation({ summary: 'List plans available for the caller role' })
  @ApiHeader(USER_ROLE_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findAll(
    @Headers('x-user-role') userRole?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    // When no x-user-role header is provided the caller is not fulfilling a
    // user role (e.g. an admin or internal service), so all plans are returned
    // unfiltered.  When a role is supplied, only plans for that role are shown.
    const user = userRole ? toCurrentUser(undefined, userRole) : undefined;
    const plans = await this.subscriptionService.getPlans(user, publishableKey);

    return successResponse(
      plans,
      'Plans retrieved successfully',
      'PLAN_LIST_SUCCESS',
    );
  }

  @Get(':planId')
  @ApiOperation({ summary: 'Get a plan by id' })
  @ApiParam({ name: 'planId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findOne(
    @Param('planId') planId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const plan = await this.subscriptionService.getPlan(
      planId,
      undefined,
      publishableKey,
    );

    return successResponse(
      plan,
      'Plan retrieved successfully',
      'PLAN_GET_SUCCESS',
    );
  }
}

@ApiTags('subscriptions')
@Controller('subscriptions')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Post()
  @ApiOperation({ summary: 'Create a draft subscription for a plan' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({
    schema: {
      type: 'object',
      required: ['planId'],
      properties: {
        planId: { type: 'string' },
      },
    },
  })
  async create(
    @AuthUser() user: CurrentUser,
    @Body() body: CreateSubscriptionInput,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const subscription = await this.subscriptionService.createSubscription(
      user,
      body,
      publishableKey,
    );

    return successResponse(
      subscription,
      'Subscription created successfully',
      'SUBSCRIPTION_CREATE_SUCCESS',
    );
  }

  @Patch(':subscriptionId/plan')
  @ApiOperation({ summary: 'Change the plan on a draft subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({
    schema: {
      type: 'object',
      required: ['planId'],
      properties: {
        planId: { type: 'string' },
      },
    },
  })
  async changePlan(
    @AuthUser() user: CurrentUser,
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ChangeSubscriptionPlanInput,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const subscription = await this.subscriptionService.changeSubscriptionPlan(
      user,
      subscriptionId,
      body,
      publishableKey,
    );

    return successResponse(
      subscription,
      'Subscription plan changed successfully',
      'SUBSCRIPTION_PLAN_UPDATE_SUCCESS',
    );
  }

  @Get('me')
  @ApiOperation({ summary: `Get the caller's current subscription` })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findCurrent(
    @AuthUser() user: CurrentUser,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const subscription = await this.subscriptionService.getCurrentSubscription(
      user,
      publishableKey,
    );

    return successResponse(
      subscription,
      'Current subscription retrieved successfully',
      'SUBSCRIPTION_GET_SUCCESS',
    );
  }
}

@ApiTags('admin/subscriptions')
@Controller('admin/subscriptions')
export class AdminSubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  @ApiOperation({
    summary: 'List subscriptions, optionally filtered by status',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['DRAFT', 'PENDING', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'REJECTED'],
  })
  async findByStatus(@Query('status') status?: SubscriptionStatus) {
    const subscriptions =
      await this.subscriptionService.listAdminSubscriptions(status);

    return successResponse(
      subscriptions,
      'Subscriptions retrieved successfully',
      'ADMIN_SUBSCRIPTION_LIST_SUCCESS',
    );
  }

  @Get(':subscriptionId')
  @ApiOperation({ summary: 'Get subscription + plan + latest payment detail' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findDetail(
    @Param('subscriptionId') subscriptionId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const detail = await this.subscriptionService.getAdminSubscriptionDetail(
      subscriptionId,
      publishableKey,
    );

    return successResponse(
      detail,
      'Subscription detail retrieved successfully',
      'ADMIN_SUBSCRIPTION_DETAIL_SUCCESS',
    );
  }

  @Post(':subscriptionId/approve')
  @ApiOperation({ summary: 'Approve a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({
    schema: {
      type: 'object',
      properties: { adminId: { type: 'string' } },
    },
  })
  async approve(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ApproveSubscriptionInput,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const subscription = await this.subscriptionService.approveSubscription(
      body.adminId ?? DEFAULT_TEMP_ADMIN_ID,
      subscriptionId,
      publishableKey,
    );

    return successResponse(
      subscription,
      'Subscription approved successfully',
      'ADMIN_SUBSCRIPTION_APPROVE_SUCCESS',
    );
  }

  @Post(':subscriptionId/reject')
  @ApiOperation({ summary: 'Reject a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({
    schema: {
      type: 'object',
      required: ['reason'],
      properties: {
        reason: {
          type: 'string',
          enum: [
            'INVALID_RECEIPT',
            'AMOUNT_MISMATCH',
            'DUPLICATE_RECEIPT',
            'SUSPECTED_FRAUD',
          ],
        },
        adminId: { type: 'string' },
      },
    },
  })
  async reject(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: RejectSubscriptionInput,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const subscription = await this.subscriptionService.rejectSubscription(
      body.adminId ?? DEFAULT_TEMP_ADMIN_ID,
      subscriptionId,
      body,
      publishableKey,
    );

    return successResponse(
      subscription,
      'Subscription rejected successfully',
      'ADMIN_SUBSCRIPTION_REJECT_SUCCESS',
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
