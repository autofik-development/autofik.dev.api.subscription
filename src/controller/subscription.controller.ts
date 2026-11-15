import {
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { errorMessage, errorStack } from '../utils/error.util';
import { successResponse } from '../utils/response.util';
import {
  AdminSubscriptionListItemDto,
  ChangeSubscriptionPlanDto,
  CreateSubscriptionDto,
  CurrentUserDto,
  RejectSubscriptionDto,
} from '../dto';
import { isSubscriberRole } from '../enum';
import type { SubscriptionStatus, UserRole } from '../enum';
import { SubscriptionService } from '../service/subscription.service';
import { AdminId, AuthUser } from '../graphql/context/auth-user-context';

const USER_ROLE_HEADER = {
  name: 'x-user-role',
  required: false,
  description: 'GARAGE | MECHANIC | CUSTOM (defaults to all if omitted)',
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
  private readonly logger = new Logger(PlanController.name);

  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  @ApiOperation({ summary: 'List plans available for the caller role' })
  @ApiHeader(USER_ROLE_HEADER)
  async findAll(@Headers('x-user-role') userRole?: string) {
    this.logger.log(`findAll start userRole=${userRole ?? 'all'}`);

    try {
      const role = toUserRole(userRole);
      const user = role ? { id: '', role } : undefined;
      const plans = await this.subscriptionService.getPlans(user);

      this.logger.log(`findAll success count=${plans.length}`);

      return successResponse(
        plans,
        'Plans retrieved successfully',
        'PLAN_LIST_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findAll failed userRole=${userRole ?? 'all'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get(':planId')
  @ApiOperation({ summary: 'Get a plan by id' })
  @ApiParam({ name: 'planId' })
  async findOne(@Param('planId') planId: string) {
    this.logger.log(`findOne start planId=${planId}`);

    try {
      const plan = await this.subscriptionService.getPlan(planId, undefined);

      this.logger.log(`findOne success planId=${planId}`);

      return successResponse(
        plan,
        'Plan retrieved successfully',
        'PLAN_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findOne failed planId=${planId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

@ApiTags('subscriptions')
@Controller('subscriptions')
export class SubscriptionController {
  private readonly logger = new Logger(SubscriptionController.name);

  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Post()
  @ApiOperation({ summary: 'Create a draft subscription for a plan' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiBody({ type: CreateSubscriptionDto })
  async create(
    @AuthUser() user: CurrentUserDto,
    @Body() body: CreateSubscriptionDto,
  ) {
    this.logger.log(`create start userId=${user.id}`);

    try {
      const subscription = await this.subscriptionService.createSubscription(
        user,
        body,
      );

      this.logger.log(`create success subscriptionId=${subscription.id}`);

      return successResponse(
        subscription,
        'Subscription created successfully',
        'SUBSCRIPTION_CREATE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `create failed userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Patch(':subscriptionId/plan')
  @ApiOperation({ summary: 'Change the plan on a draft subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiBody({ type: ChangeSubscriptionPlanDto })
  async changePlan(
    @AuthUser() user: CurrentUserDto,
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ChangeSubscriptionPlanDto,
  ) {
    this.logger.log(
      `changePlan start subscriptionId=${subscriptionId} userId=${user.id}`,
    );

    try {
      const subscription =
        await this.subscriptionService.changeSubscriptionPlan(
          user,
          subscriptionId,
          body,
        );

      this.logger.log(`changePlan success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription plan changed successfully',
        'SUBSCRIPTION_PLAN_UPDATE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `changePlan failed subscriptionId=${subscriptionId} userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get('me')
  @ApiOperation({ summary: `Get the caller's current subscription` })
  @ApiHeader(AUTHORIZATION_HEADER)
  async findCurrent(@AuthUser() user: CurrentUserDto) {
    this.logger.log(`findCurrent start userId=${user.id}`);

    try {
      const subscription =
        await this.subscriptionService.getCurrentSubscription(user);

      this.logger.log(`findCurrent success userId=${user.id}`);

      return successResponse(
        subscription,
        'Current subscription retrieved successfully',
        'SUBSCRIPTION_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findCurrent failed userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

@ApiTags('admin/subscriptions')
@Controller('admin/subscriptions')
export class AdminSubscriptionController {
  private readonly logger = new Logger(AdminSubscriptionController.name);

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
  // The rows travel inside the successResponse envelope, so the envelope is
  // described here with the row DTO as its `data` items.
  @ApiExtraModels(AdminSubscriptionListItemDto)
  @ApiOkResponse({
    description:
      'Newest first. Each row is a subscription plus, when available, its catalogue plan and latest payment.',
    schema: {
      properties: {
        status: { type: 'string', example: 'success' },
        message: { type: 'string' },
        code: { type: 'string', example: 'ADMIN_SUBSCRIPTION_LIST_SUCCESS' },
        data: {
          type: 'array',
          items: { $ref: getSchemaPath(AdminSubscriptionListItemDto) },
        },
      },
    },
  })
  async findByStatus(@Query('status') status?: SubscriptionStatus) {
    this.logger.log(`findByStatus start status=${status ?? 'all'}`);

    try {
      const subscriptions =
        await this.subscriptionService.listAdminSubscriptions(status);

      this.logger.log(`findByStatus success count=${subscriptions.length}`);

      return successResponse(
        subscriptions,
        'Subscriptions retrieved successfully',
        'ADMIN_SUBSCRIPTION_LIST_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findByStatus failed status=${status ?? 'all'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get(':subscriptionId')
  @ApiOperation({ summary: 'Get subscription + plan + latest payment detail' })
  @ApiParam({ name: 'subscriptionId' })
  async findDetail(@Param('subscriptionId') subscriptionId: string) {
    this.logger.log(`findDetail start subscriptionId=${subscriptionId}`);

    try {
      const detail =
        await this.subscriptionService.getAdminSubscriptionDetail(
          subscriptionId,
        );

      this.logger.log(`findDetail success subscriptionId=${subscriptionId}`);

      return successResponse(
        detail,
        'Subscription detail retrieved successfully',
        'ADMIN_SUBSCRIPTION_DETAIL_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findDetail failed subscriptionId=${subscriptionId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Post(':subscriptionId/approve')
  @ApiOperation({ summary: 'Approve a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  async approve(
    @AdminId() adminId: string | undefined,
    @Param('subscriptionId') subscriptionId: string,
  ) {
    this.logger.log(
      `approve start subscriptionId=${subscriptionId} adminId=${adminId ?? 'none'}`,
    );

    try {
      const subscription = await this.subscriptionService.approveSubscription(
        adminId,
        subscriptionId,
      );

      this.logger.log(`approve success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription approved successfully',
        'ADMIN_SUBSCRIPTION_APPROVE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `approve failed subscriptionId=${subscriptionId} adminId=${adminId ?? 'none'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Post(':subscriptionId/reject')
  @ApiOperation({ summary: 'Reject a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiBody({ type: RejectSubscriptionDto })
  async reject(
    @AdminId() adminId: string | undefined,
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: RejectSubscriptionDto,
  ) {
    this.logger.log(
      `reject start subscriptionId=${subscriptionId} adminId=${adminId ?? 'none'}`,
    );

    try {
      const subscription = await this.subscriptionService.rejectSubscription(
        adminId,
        subscriptionId,
        body,
      );

      this.logger.log(`reject success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription rejected successfully',
        'ADMIN_SUBSCRIPTION_REJECT_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `reject failed subscriptionId=${subscriptionId} adminId=${adminId ?? 'none'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

/**
 * The x-user-role filter for the plan list, kept as sent (e.g. "user",
 * "CUSTOM", "mechanic", "single-garage", "SHOP"); plans are matched with
 * sameRole. Anything that is not a subscriber role lists every plan.
 */
function toUserRole(value?: string): UserRole | undefined {
  return value !== undefined && isSubscriberRole(value)
    ? value.trim()
    : undefined;
}
