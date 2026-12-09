import {
  UPLOAD_MAX_BACKGROUND_BYTES,
  UPLOAD_MAX_CUSTOM_BACKGROUNDS,
} from '@my-agent/shared';

export const PET_BACKGROUND_UPLOAD_PURPOSE = 'pet_background' as const;

/**
 * Pet-owned upload policy for custom background gallery assets.
 * Registered into the domain-neutral UploadService at the gateway composition point.
 * Keeps zero imports from media/ so persona -> media boundary remains strictly clean.
 */
export const PET_BACKGROUND_UPLOAD_POLICY = {
  allowedKinds: ['image'] as const,
  allowedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.apng'] as const,
  maxBytesByKind: {
    image: UPLOAD_MAX_BACKGROUND_BYTES,
  },
  unsupportedTypeError: {
    status: 415 as const,
    code: 'UNSUPPORTED_BACKGROUND_TYPE',
    message: '自定义宠物背景仅支持静态图或动图（jpg / png / webp / gif / apng，禁止 svg）。',
  },
  maxCount: UPLOAD_MAX_CUSTOM_BACKGROUNDS,
  maxCountError: {
    status: 400 as const,
    code: 'MAX_BACKGROUNDS_REACHED',
    message: `最多保留 ${UPLOAD_MAX_CUSTOM_BACKGROUNDS} 张自定义背景，请先删除旧背景后再上传。`,
  },
  buildRelPath: ({ uploadId, ext }: { uploadId: string; ext: string }) =>
    `backgrounds/${uploadId}${ext}`,
};
