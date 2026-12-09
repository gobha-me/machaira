import type { AuthUser } from './auth.js'
import type { TranslationVisibilityService } from './translation-visibility.js'

declare module 'fastify' {
  interface FastifyInstance {
    translationVisibility: TranslationVisibilityService
  }
  interface FastifyRequest {
    authUser: AuthUser | null
  }
}

export {}
