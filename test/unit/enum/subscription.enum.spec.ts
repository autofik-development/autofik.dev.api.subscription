import {
  SUBSCRIBER_ROLE_GROUPS,
  isSubscriberRole,
  roleGroup,
  sameRole,
} from '../../../src/enum';

describe('subscription.enum role helpers', () => {
  describe('roleGroup', () => {
    it.each([
      ['user', 'CUSTOMER'],
      ['USER', 'CUSTOMER'],
      ['customer', 'CUSTOMER'],
      ['CUSTOM', 'CUSTOMER'],
      ['  custom  ', 'CUSTOMER'],
    ])('maps customer alias %j to %s', (input, expected) => {
      expect(roleGroup(input)).toBe(expected);
    });

    it.each([
      ['garage', 'GARAGE'],
      ['GARAGE', 'GARAGE'],
      ['single-garage', 'GARAGE'],
      ['multiple-garage', 'GARAGE'],
      ['SHOP', 'GARAGE'],
      ['  shop ', 'GARAGE'],
    ])('maps garage alias %j to %s', (input, expected) => {
      expect(roleGroup(input)).toBe(expected);
    });

    it.each([
      ['mechanic', 'MECHANIC'],
      ['MECHANIC', 'MECHANIC'],
      ['admin', 'ADMIN'],
    ])('normalizes %j to uppercase %s', (input, expected) => {
      expect(roleGroup(input)).toBe(expected);
    });

    it.each([undefined, null, '', '   ', 123, {}, []])(
      'returns undefined for non-string or blank role %p',
      (input) => {
        expect(roleGroup(input)).toBeUndefined();
      },
    );
  });

  describe('sameRole', () => {
    it('returns true for roles within the same subscriber group', () => {
      expect(sameRole('user', 'CUSTOMER')).toBe(true);
      expect(sameRole('CUSTOM', 'customer')).toBe(true);
      expect(sameRole('single-garage', 'GARAGE')).toBe(true);
      expect(sameRole('SHOP', 'multiple-garage')).toBe(true);
      expect(sameRole('mechanic', 'MECHANIC')).toBe(true);
    });

    it('returns false across distinct groups or invalid roles', () => {
      expect(sameRole('user', 'MECHANIC')).toBe(false);
      expect(sameRole('mechanic', 'GARAGE')).toBe(false);
      expect(sameRole(undefined, 'MECHANIC')).toBe(false);
      expect(sameRole('', '')).toBe(false);
    });
  });

  describe('isSubscriberRole', () => {
    it('exposes the three expected subscriber role groups', () => {
      expect(SUBSCRIBER_ROLE_GROUPS).toEqual([
        'CUSTOMER',
        'MECHANIC',
        'GARAGE',
      ]);
    });

    it.each([
      'user',
      'customer',
      'CUSTOM',
      'mechanic',
      'MECHANIC',
      'garage',
      'single-garage',
      'multiple-garage',
      'SHOP',
    ])('accepts subscriber role %j', (role) => {
      expect(isSubscriberRole(role)).toBe(true);
    });

    it.each(['admin', 'ADMIN', 'shop-owner', '', undefined, null, 42, {}])(
      'rejects non-subscriber role %p',
      (role) => {
        expect(isSubscriberRole(role)).toBe(false);
      },
    );
  });
});
