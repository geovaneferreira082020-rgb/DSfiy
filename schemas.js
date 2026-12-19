import { z } from 'zod';

const SAFE_TEXT = /^[^\p{Cc}\p{Cs}\p{Co}\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+$/u;

const songId = z.string().regex(/^[a-z0-9_]{1,30}$/, 'Faixa inválida');

const displayName = z
  .string()
  .trim()
  .min(1, 'Nome inválido')
  .max(40, 'Nome inválido')
  .regex(SAFE_TEXT, 'Nome inválido');

export const registerSchema = z
  .object({
    username: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{3,20}$/, 'Usuário inválido'),
    name: displayName,
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email('E-mail inválido')
      .max(120, 'E-mail inválido'),
    password: z
      .string()
      .min(12, 'Mínimo 12 caracteres')
      .max(128, 'Máximo 128 caracteres'),
    inviteCode: z
      .string()
      .min(1, 'Código de convite obrigatório')
      .max(64, 'Código de convite inválido')
  })
  .strict();

export const loginSchema = z
  .object({
    identifier: z.string().trim().toLowerCase().min(3).max(120),
    password: z.string().min(1).max(128)
  })
  .strict();

export const likeSchema = z.object({ songId }).strict();

export const playlistCreateSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Nome inválido')
      .max(40, 'Nome inválido')
      .regex(SAFE_TEXT, 'Nome inválido'),
    songIds: z
      .array(songId)
      .max(200)
      .default([])
      .transform((ids) => [...new Set(ids)])
  })
  .strict();

export const userPatchSchema = z
  .object({
    name: displayName.optional(),
    prefs: z
      .object({
        rpm: z.union([z.literal(33), z.literal(45), z.literal(78)]).optional(),
        vol: z.number().min(0).max(1).optional()
      })
      .strict()
      .optional()
  })
  .strict()
  .refine((value) => value.name !== undefined || value.prefs !== undefined, 'Nada para atualizar');

export const idParam = z.object({
  id: z
    .string()
    .regex(/^[0-9]{1,10}$/)
    .transform(Number)
    .pipe(z.number().int().positive().max(2_147_483_647))
});

export const pageQuery = z
  .object({
    page: z.coerce.number().int().min(0).max(10000).default(0)
  })
  .strict();

export const adminSongSchema = z
  .object({
    title: z.string().trim().min(1, 'Título e artista obrigatórios').max(100).regex(SAFE_TEXT, 'Título inválido'),
    artist: z.string().trim().min(1, 'Título e artista obrigatórios').max(100).regex(SAFE_TEXT, 'Artista inválido'),
    album: z
      .string()
      .trim()
      .max(100)
      .refine((v) => v === '' || SAFE_TEXT.test(v), 'Álbum inválido')
      .transform((v) => v || 'Single')
      .default('Single'),
    dur: z.preprocess(
      (v) => (v === '' || v === null || v === undefined ? undefined : v),
      z.coerce.number().int().min(1).max(86400).default(180)
    )
  })
  .strict();
