// Prints the KRO ResourceGraphDefinition that one installation of the application becomes.
import { application } from './application.js';

const yaml = application.composition.factory('kro').toYaml();
console.log(yaml);
