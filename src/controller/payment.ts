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
import { TelegramService } from '../service/telegrambot';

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

constructor(
  private readonly paymentService: PaymentService,
  private readonly telegramService: TelegramService,
) {}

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

      // CHANGED: NEW BLOCK. After the payment is saved, send it to the
      // admins on Telegram (receipt + details + Approve/Reject buttons).
      // `void` + `.catch` means we don't wait for Telegram, so a Telegram
      // error can never delay or break the user's response.

      // TEMPORARY: uncomment once to see the real fields of `result`,
      // then fix the names (id / amount) below if they differ:
      // this.logger.log(`payment result: ${JSON.stringify(result)}`);

      // CHANGED: fixes the red line. Cast through `unknown` first so
      // TypeScript accepts the conversion.
      const info = (result ?? {}) as unknown as Record<string, unknown>;

      void this.telegramService
        .notifyPayment({
          subscriptionId,
          userId: user.id,
          // field names are guesses; adjust after the log above
          paymentId: info.id || info._id ? String(info.id ?? info._id) : undefined,
          amount: info.amount as number | string | undefined,
          // pass the uploaded file so the admin can view the receipt
          receipt: receipt
            ? {
                buffer: receipt.buffer,
                mimetype: receipt.mimetype,
                filename: receipt.originalname ?? 'receipt',
              }
            : undefined,
        })
        .catch((err) =>
          this.logger.error(
            `Telegram notify failed subscriptionId=${subscriptionId}: ${errorMessage(err)}`,
            errorStack(err),
          ),
        );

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
  ) {
    this.logger.log(
      `findPayment start paymentId=${paymentId} userId=${user.id}`,
    );

    try {
      const payment = await this.paymentService.getPayment(user, paymentId);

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