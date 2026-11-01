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
import type { UploadableFile } from '../utils/s3Utils';
import { PaymentService } from '../service';
import { AuthUser } from '../graphql/context/authUserContext';
import { MAX_RECEIPT_BYTES } from '../utils/receiptValidation';

const AUTHORIZATION_HEADER = {
  name: 'authorization',
  required: true,
  description:
    "Bearer access token. The caller's userId/role are resolved from the user service and cannot be supplied directly.",
};

@ApiTags('subscriptions')
@Controller('subscriptions')
export class PaymentController {
  private readonly logger = new Logger(PaymentController.name);

  constructor(private readonly paymentService: PaymentService) {}

  @Post(':subscriptionId/payment')
  @UseInterceptors(
    FileInterceptor('receipt', {
      limits: { fileSize: MAX_RECEIPT_BYTES, files: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Submit payment for a draft subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiBody({
    description:
      'Upload a payment receipt (JPEG, PNG, WebP, HEIC/HEIF or PDF, up to 15 MB)',
    required: true,
    schema: {
      type: 'object',
      properties: {
        receipt: { type: 'string', format: 'binary' },
      },
      required: ['receipt'],
    },
  })
  async submitPayment(
    @AuthUser() user: CurrentUserDto,
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: Omit<CreatePaymentDto, 'subscriptionId'>,
    @UploadedFile() receipt?: UploadableFile,
  ) {
    this.logger.log(
      `submitPayment start subscriptionId=${subscriptionId} userId=${user.id} hasReceiptFile=${Boolean(receipt)}`,
    );

    try {
      const result = await this.paymentService.submitPayment(
        user,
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
        `submitPayment failed subscriptionId=${subscriptionId} userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get('payments/:paymentId')
  @ApiOperation({ summary: 'Get a payment by id' })
  @ApiParam({ name: 'paymentId' })
  @ApiHeader(AUTHORIZATION_HEADER)
  async findPayment(
    @AuthUser() user: CurrentUserDto,
    @Param('paymentId') paymentId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(
      `findPayment start paymentId=${paymentId} userId=${user.id}`,
    );

    try {
      const payment = await this.paymentService.getPayment(
        user,
        paymentId,
        publishableKey,
      );

      this.logger.log(`findPayment success paymentId=${paymentId}`);

      return successResponse(
        payment,
        'Payment retrieved successfully',
        'PAYMENT_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findPayment failed paymentId=${paymentId} userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}
