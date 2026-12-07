import { describe, it, expect } from 'vitest';
import {
  isForbiddenMetaCdnUrl,
  resolveSafeTemplateHeaderUrl,
} from '../src/services/whatsapp/crmMessageSender.js';
import { extractPublicMediaAssetId } from '../src/services/whatsapp/metaApiClient.js';

describe('WhatsApp CRM Template Header Image Resolution', () => {
  const sampleUuid = '123e4567-e89b-12d3-a456-426614174000';

  it('extracts UUIDs from relative and absolute public-media asset URLs', () => {
    expect(extractPublicMediaAssetId(`/api/v1/crm/public-media/${sampleUuid}`)).toBe(sampleUuid);
    expect(extractPublicMediaAssetId(`https://hrms.businz.com/api/v1/crm/public-media/${sampleUuid}`)).toBe(sampleUuid);
    expect(extractPublicMediaAssetId('https://hrms.businz.com/vrm-banner.png')).toBeNull();
    expect(extractPublicMediaAssetId('URL IMAGE')).toBeNull();
  });

  it('allows uploaded public-media URLs and valid external HTTPS URLs while rejecting Meta CDN and raw filenames', () => {
    expect(isForbiddenMetaCdnUrl(`/api/v1/crm/public-media/${sampleUuid}`)).toBe(false);
    expect(isForbiddenMetaCdnUrl(`https://hrms.businz.com/api/v1/crm/public-media/${sampleUuid}`)).toBe(false);
    expect(isForbiddenMetaCdnUrl('https://cdn.example.com/promo.png')).toBe(false);
    expect(isForbiddenMetaCdnUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(false);

    expect(isForbiddenMetaCdnUrl('https://scontent.whatsapp.net/v/t61.29466-34/123')).toBe(true);
    expect(isForbiddenMetaCdnUrl('https://lookaside.fbsbx.com/wa_business/123')).toBe(true);
    expect(isForbiddenMetaCdnUrl('URL IMAGE')).toBe(true);
    expect(isForbiddenMetaCdnUrl('my-banner.png')).toBe(true);
    expect(isForbiddenMetaCdnUrl('')).toBe(true);
  });

  it('prefers explicit requested header image URL over template default and fallback banner', () => {
    const uploadedUrl = `https://hrms.businz.com/api/v1/crm/public-media/${sampleUuid}`;
    expect(
      resolveSafeTemplateHeaderUrl({
        requestedUrl: uploadedUrl,
        templateHeaderType: 'IMAGE',
        templateHeaderContent: 'https://hrms.businz.com/vrm-banner.png',
        templateHeaderExample: ['https://scontent.whatsapp.net/expired'],
      })
    ).toBe(uploadedUrl);

    expect(
      resolveSafeTemplateHeaderUrl({
        requestedUrl: null,
        templateHeaderType: 'IMAGE',
        templateHeaderContent: uploadedUrl,
        templateHeaderExample: ['https://scontent.whatsapp.net/expired'],
      })
    ).toBe(uploadedUrl);

    // Falls back to default banner only when all candidates are missing/forbidden
    expect(
      resolveSafeTemplateHeaderUrl({
        requestedUrl: null,
        templateHeaderType: 'IMAGE',
        templateHeaderContent: 'URL IMAGE',
        templateHeaderExample: ['https://scontent.whatsapp.net/expired'],
      })
    ).toBe('https://hrms.businz.com/vrm-banner.png');
  });
});
