import { employeeRepository, EmployeeSalaryStructureRecord } from '../repositories/employeeRepository.js';
import { SalaryStructureInput } from '../types/payroll.js';
import { computeSalaryStructure } from './calculationEngine.js';

export class SalaryStructureService {
  async getStructure(employeeId: string, companyId = 'company-a'): Promise<EmployeeSalaryStructureRecord> {
    const structure = await employeeRepository.getSalaryStructure(employeeId, companyId);
    if (!structure) {
      throw new Error(`Salary structure for employee ${employeeId} not found`);
    }
    return structure;
  }

  async saveStructure(
    employeeId: string,
    input: SalaryStructureInput & { effectiveFrom?: string; effectiveTo?: string | null },
    companyId = 'company-a'
  ): Promise<EmployeeSalaryStructureRecord> {
    // Validate that the structure satisfies the 100% percentage rule
    computeSalaryStructure(input);
    return employeeRepository.saveSalaryStructure(employeeId, input, companyId);
  }
}

export const salaryStructureService = new SalaryStructureService();
