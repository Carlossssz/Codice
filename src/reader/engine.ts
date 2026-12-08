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
  horizontalMargin: number
  margins: boolean
  colorPresets: ColorPreset[]
}

export const defaults: Preferences = {
  alignment: 'original', family: 'Georgia, serif', size: 19, ink: '#342e26', paper: '#f6f0e5',
  leading: 1.6, spread: 'none',
  horizontalMargin: 16, margins: true,
  colorPresets: [
    { name: 'Laranja Vibrante', ink: '#000000', paper: '#f8934e' },
    { name: 'Terracota', ink: '#ffffff', paper: '#290d00' },
    { name: 'Areia', ink: '#000000', paper: '#eabc7b' },
    { name: 'Contrastada', ink: '#ffffff', paper: '#000000' },
  ],
}
