// Reader preferences. Pages are laid out and painted by the native engine
// (see era.ts); these values become its configuration.

export type ColorPreset = { name: string; ink: string; paper: string }

export type Preferences = {
  alignment: 'original' | 'left' | 'center' | 'right' | 'justify'
  family: string
  size: number
  ink: string
  paper: string
  leading: number
  spread: 'none' | 'always'
  /** Pages one under the other, scrolled down, instead of turned sideways. */
  scroll: boolean
  horizontalMargin: number
  margins: boolean
  /** Break words at the end of a line (hyphenation) when the text is justified. */
  hyphenation: boolean
  colorPresets: ColorPreset[]
}

export const defaults: Preferences = {
  alignment: 'left', family: 'Georgia, serif', size: 16, ink: '#342e26', paper: '#f6f0e5',
  leading: 1.6, spread: 'none', scroll: false,
  horizontalMargin: 25, margins: true, hyphenation: false,
  colorPresets: [
    { name: 'Laranja Vibrante', ink: '#000000', paper: '#f8934e' },
    { name: 'Terracota', ink: '#ffffff', paper: '#290d00' },
    { name: 'Areia', ink: '#000000', paper: '#eabc7b' },
    { name: 'Contrastada', ink: '#ffffff', paper: '#000000' },
  ],
}
