import test from 'node:test';
import assert from 'node:assert/strict';
import { requiresOperationalMelWork } from '../src/work/mel-general-kickoff.js';
test('explicit PowerShell mission cannot fall back to text-only work', () => {
 for (const shell of ['PowerShell','pwsh']) assert.equal(requiresOperationalMelWork(`Execute ${shell} pour relever les informations techniques et produire un compte rendu exact de chaque resultat obtenu pendant cette mission complete.`),true);
});
test('short explicit shell instruction is operational, not a definition question', () => { assert.equal(requiresOperationalMelWork('Execute PowerShell pour afficher la version.'),true); assert.equal(requiresOperationalMelWork('Que signifie PowerShell ?'),false); });
