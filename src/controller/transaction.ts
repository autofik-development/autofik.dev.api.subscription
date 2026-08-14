import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { successResponse } from '../utils/responseUtils';
import { TransactionService } from '../service/transaction';

@ApiTags('transactions')
@Controller('transactions')
export class TransactionController {
  constructor(private readonly transactionService: TransactionService) {}

  @Get(':transactionId')
  @ApiOperation({ summary: 'Get a transaction by id' })
  @ApiParam({ name: 'transactionId' })
  async findOne(@Param('transactionId') transactionId: string) {
    const transaction =
      await this.transactionService.getTransaction(transactionId);

    return successResponse(
      transaction,
      'Transaction retrieved successfully',
      'TRANSACTION_GET_SUCCESS',
    );
  }
}
