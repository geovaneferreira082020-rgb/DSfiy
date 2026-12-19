import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const EXAMPLE_VALUE = /troque|change|replace|example|exemplo|placeholder/i;
const WEAK_SECRET_WORD = /secret|senha|password/i;

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    DATABASE_URL: z
      .string()
      .url('DATABASE_URL inválida')
      .refine((v) => /^postgres(ql)?:\/\//i.test(v), 'DATABASE_URL deve usar o esquema postgresql://')
      .refine((v) => !/troque/i.test(v), 'DATABASE_URL contém o valor de exemplo'),
    DATABASE_SSL: z.enum(['require', 'disable']).default('require'),
    DATABASE_CA: z
      .string()
      .optional()
      .transform((v) => (v ? v.replace(/\\n/g, '\n') : undefined)),
    JWT_SECRET: z
      .string()
      .min(64, 'JWT_SECRET precisa ter pelo menos 64 caracteres')
      .refine((v) => !EXAMPLE_VALUE.test(v) && !WEAK_SECRET_WORD.test(v), 'JWT_SECRET parece um valor de exemplo')
      .refine((v) => new Set(v).size >= 16, 'JWT_SECRET tem entropia insuficiente'),
    JWT_ISSUER: z.string().min(3).max(64).default('dsfiy-api'),
    JWT_AUDIENCE: z.string().min(3).max(64).default('dsfiy-desktop'),
    INVITE_CODE: z
      .string()
      .min(12, 'INVITE_CODE precisa ter pelo menos 12 caracteres')
      .max(64)
      .refine((v) => !EXAMPLE_VALUE.test(v), 'INVITE_CODE parece um valor de exemplo'),
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production' && value.DATABASE_SSL === 'disable') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_SSL'],
        message: 'DATABASE_SSL=disable não é permitido em produção'
      });
    }
  });

const result = schema.safeParse(process.env);

if (!result.success) {
  for (const issue of result.error.issues) {
    console.error(`[env] ${issue.path.join('.') || 'config'}: ${issue.message}`);
  }
  process.exit(1);
}

export const env = Object.freeze(result.data);
