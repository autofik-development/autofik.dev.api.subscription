import { Controller, Get, Headers, Logger, Param } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { errorMessage, errorStack } from '../utils/error.util';
import { successResponse } from '../utils/response.util';
import { TransactionService } from '../service/transaction.service';
import { AuthUser } from '../graphql/context/auth-user-context';
import type { CurrentUserDto } from '../dto';

@ApiTags('transactions')
@Controller('transactions')
export class TransactionController {
  private readonly logger = new Logger(TransactionController.name);

  constructor(private readonly transactionService: TransactionService) {}

  @Get(':transactionId')
  @ApiOperation({ summary: 'Get a transaction by id' })
  @ApiParam({ name: 'transactionId' })
  async findOne(
    @AuthUser() user: CurrentUserDto,
    @Param('transactionId') transactionId: string,
  ) {
    this.logger.log(`findOne start transactionId=${transactionId}`);

    try {
      const transaction = await this.transactionService.getOwnedTransaction(
        user,
        transactionId,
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
