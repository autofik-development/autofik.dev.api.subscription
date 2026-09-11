import {
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { errorMessage, errorStack } from '../utils/errorUtils';
import { successResponse } from '../utils/responseUtils';
import { CreatePaymentDto, CurrentUserDto } from '../dto';
import type { UserRole } from '../enum';
import type { UploadableFile } from '../utils/s3Utils';
import { PaymentService } from '../service';

const DEFAULT_TEMP_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEFAULT_TEMP_ROLE: UserRole = 'MECHANIC';

const USER_ID_HEADER = {
  name: 'x-user-id',
  required: false,
  description: `Caller's user id (defaults to a temp id if omitted)`,
};
const USER_ROLE_HEADER = {
  name: 'x-user-role',
  required: false,
  description: 'GARAGE | MECHANIC | CUSTOM (defaults to MECHANIC if omitted)',
};

@ApiTags('subscriptions')
@Controller('subscriptions')
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);

  constructor(private readonly paymentService: PaymentService) {}

  @Post(':subscriptionId/payment')
  @UseInterceptors(FileInterceptor('receipt'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Submit payment for a draft subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(USER_ID_HEADER)
  @ApiHeader(USER_ROLE_HEADER)
  @ApiBody({
    description: 'Upload a payment receipt file and optional receipt metadata',
    required: true,
    schema: {
      type: 'object',
      properties: {
        receipt: { type: 'string', format: 'binary' },
        receiptUrl: { type: 'string' },
        receiptKey: { type: 'string' },
      },
      required: ['receipt'],
    },
  })
  async submitPayment(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: Omit<CreatePaymentDto, 'subscriptionId'>,
    @UploadedFile() receipt?: UploadableFile,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    const currentUser: CurrentUserDto = {
      id: userId ?? DEFAULT_TEMP_USER_ID,
      role: (userRole?.trim().toUpperCase() as UserRole) ?? DEFAULT_TEMP_ROLE,
    };

    this.logger.log(
      `submitPayment start subscriptionId=${subscriptionId} userId=${currentUser.id} hasReceiptFile=${Boolean(receipt)}`,
    );

    try {
      const result = await this.paymentService.submitPayment(
        currentUser,
        {
          subscriptionId,
          ...body,
        },
        receipt,
      );

      this.logger.log(`submitPayment success subscriptionId=${subscriptionId}`);

      return successResponse(
        result,
        'Payment submitted successfully',
        'SUBSCRIPTION_PAYMENT_SUBMIT_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `submitPayment failed subscriptionId=${subscriptionId} userId=${currentUser.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get('payments/:paymentId')
  @ApiOperation({ summary: 'Get a payment by id' })
  @ApiParam({ name: 'paymentId' })
  @ApiHeader(USER_ID_HEADER)
  @ApiHeader(USER_ROLE_HEADER)
  async findPayment(
    @Param('paymentId') paymentId: string,
    @Headers('x-user-id') userId?: string,
    @Headers('x-user-role') userRole?: string,
  ) {
    const currentUser: CurrentUserDto = {
      id: userId ?? DEFAULT_TEMP_USER_ID,
      role: (userRole?.trim().toUpperCase() as UserRole) ?? DEFAULT_TEMP_ROLE,
    };

    this.logger.log(
      `findPayment start paymentId=${paymentId} userId=${currentUser.id}`,
    );

    try {
      const payment = await this.paymentService.getPayment(
        currentUser,
        paymentId,
      );

      this.logger.log(`findPayment success paymentId=${paymentId}`);

      return successResponse(
        payment,
        'Payment retrieved successfully',
        'PAYMENT_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findPayment failed paymentId=${paymentId} userId=${currentUser.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}
