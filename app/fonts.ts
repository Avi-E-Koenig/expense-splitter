import { IBM_Plex_Mono, Manrope } from 'next/font/google'

// Manrope is a variable font: every weight from 400 to 800 in one file.
export const manrope = Manrope({
  subsets: ['latin'],
  variable: '--font-manrope',
})

// Plex Mono isn't variable, so only the weights the brand kit uses for
// amounts, tags and metadata are fetched.
export const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-mono',
})
