import { BadRequestException, Logger } from '@nestjs/common';
import { PaymentController } from '../../../src/controller/payment.controller';
import type { CurrentUserDto } from '../../../src/dto';
import type { PaymentService } from '../../../src/service/payment.service';
import type { UploadableFile } from '../../../src/utils/s3.service';

describe('PaymentController', () => {
  const user: CurrentUserDto = { id: 'u-1', role: 'MECHANIC' };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('delegates submitPayment with merged subscriptionId and receipt file', async () => {
    const submission = {
      subscription: { id: 'sub-1', status: 'PENDING' },
      payment: { id: 'pay-1', status: 'PENDING' },
    };
    const submitPayment = jest.fn().mockResolvedValue(submission);
    const controller = new PaymentController({
      submitPayment,
    } as unknown as PaymentService);
    const file: UploadableFile = {
      originalname: 'r.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff]),
      size: 3,
    };

    const res = await controller.submitPayment(
      user,
      'sub-1',
      { transactionHash: 'hash-1' },
      file,
    );

    expect(submitPayment).toHaveBeenCalledWith(
      user,
      { subscriptionId: 'sub-1', transactionHash: 'hash-1' },
      file,
    );
    expect(res).toEqual({
      status: 'success',
      message: 'Payment submitted successfully',
      code: 'SUBSCRIPTION_PAYMENT_SUBMIT_SUCCESS',
      data: submission,
    });
  });

  it('delegates findPayment and rethrows service errors', async () => {
    const payment = { id: 'pay-1', userId: 'u-1', amount: 99 };
    const getPayment = jest
      .fn()
      .mockResolvedValueOnce(payment)
      .mockRejectedValueOnce(new BadRequestException('bad id'));
    const controller = new PaymentController({
      getPayment,
    } as unknown as PaymentService);

    await expect(controller.findPayment(user, 'pay-1')).resolves.toEqual({
      status: 'success',
      message: 'Payment retrieved successfully',
      code: 'PAYMENT_GET_SUCCESS',
      data: payment,
    });
    expect(getPayment).toHaveBeenCalledWith(user, 'pay-1');

    await expect(controller.findPayment(user, 'bad')).rejects.toThrow(
      BadRequestException,
    );
  });
});
