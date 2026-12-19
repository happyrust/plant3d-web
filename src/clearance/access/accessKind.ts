import { ref } from 'vue';

export const accessKind = ref<'valve' | 'equipment' | 'path'>('valve');

export const branchEntry = ref<{ kind: 'support' | 'opening' }>();
