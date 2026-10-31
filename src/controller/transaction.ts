import { Controller, Get, Headers, Logger, Param } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { errorMessage, errorStack } from '../utils/errorUtils';
import { successResponse } from '../utils/responseUtils';
import { TransactionService } from '../service/transaction';
import { AuthUser } from '../graphql/context/authUserContext';
import type { CurrentUserDto } from '../dto';

const PUBLISHABLE_KEY_HEADER = {
  name: 'x-publishable-api-key',
  required: false,
  description:
    'Medusa publishable API key. Optional when configured via MEDUSA_PUBLISHABLE_API_KEY.',
};

@ApiTags('transactions')
@Controller('transactions')
export class TransactionController {
  private readonly logger = new Logger(TransactionController.name);

  constructor(private readonly transactionService: TransactionService) {}

  @Get(':transactionId')
  @ApiOperation({ summary: 'Get a transaction by id' })
  @ApiParam({ name: 'transactionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findOne(
    @AuthUser() user: CurrentUserDto,
    @Param('transactionId') transactionId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`findOne start transactionId=${transactionId}`);

    try {
      const transaction = await this.transactionService.getOwnedTransaction(
        user,
        transactionId,
        publishableKey,
      );

      this.logger.log(`findOne success transactionId=${transactionId}`);

      return successResponse(
        transaction,
        'Transaction retrieved successfully',
        'TRANSACTION_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findOne failed transactionId=${transactionId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}
