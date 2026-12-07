import React, { useState } from 'react';
import { CustomerContact } from '../../types/customer';
import { AddCustomerView } from './AddCustomerView';
import { CustomerRecordsView } from './CustomerRecordsView';
import { SendWhatsAppModal } from './SendWhatsAppModal';
import {
  Table,
  Camera,
  Contact2
} from 'lucide-react';

export type CustomerModuleTab = 'add_customer' | 'records';

interface CustomerModuleProps {
  initialTab?: CustomerModuleTab;
}

export const CustomerModule: React.FC<CustomerModuleProps> = ({
  initialTab = 'records'
}) => {
  const [activeTab, setActiveTab] = useState<CustomerModuleTab>(initialTab);
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);

  // Send WhatsApp modal trigger from anywhere
  const [activeSendCustomer, setActiveSendCustomer] = useState<CustomerContact | null>(null);

  const tabs: { id: CustomerModuleTab; label: string; icon: React.ElementType }[] = [
    { id: 'records', label: 'Contact Directory', icon: Table },
    { id: 'add_customer', label: 'Scan Visiting Card', icon: Camera }
  ];

  const handleTabSwitch = (nextTab: CustomerModuleTab) => {
    setActiveTab(nextTab);
    if (nextTab === 'records') {
      setRefreshTrigger(prev => prev + 1);
    }
  };

  return (
    <div className="customer-module-wrapper">
      {/* Compact Apple-Inspired Page Header with Segmented Tabs */}
      <div className="customer-unified-header">
        <div className="customer-header-left">
          <div className="customer-header-icon-box" aria-hidden="true">
            <Contact2 size={20} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <h1 className="customer-header-title">Contact Card Scanner</h1>
            </div>
          </div>
        </div>

        {/* Segmented Navigation Tabs */}
        <div className="customer-segmented-tabs" role="tablist" aria-label="Contact Card Scanner Views">
          {tabs.map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleTabSwitch(tab.id)}
                className={`customer-segment-tab ${isActive ? 'active' : ''}`}
              >
                <Icon size={15} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Keep AddCustomerView mounted so switching tabs never discards entered form state */}
      <div
        style={{
          display: activeTab === 'add_customer' ? 'block' : 'none',
          width: '100%'
        }}
      >
        <AddCustomerView
          onCustomerSaved={() => {
            setRefreshTrigger(prev => prev + 1);
          }}
          onNavigateToRecords={() => handleTabSwitch('records')}
        />
      </div>

      <div
        style={{
          display: activeTab === 'records' ? 'block' : 'none',
          width: '100%'
        }}
      >
        <CustomerRecordsView
          refreshTrigger={refreshTrigger}
          onOpenSendWhatsApp={c => setActiveSendCustomer(c)}
          onNavigateToAddCustomer={() => handleTabSwitch('add_customer')}
        />
      </div>

      {/* Send WhatsApp Modal from Records */}
      {activeSendCustomer && (
        <SendWhatsAppModal
          customer={activeSendCustomer}
          isOpen={Boolean(activeSendCustomer)}
          onClose={() => setActiveSendCustomer(null)}
          onSuccess={() => {
            setActiveSendCustomer(null);
            setRefreshTrigger(prev => prev + 1);
          }}
        />
      )}
    </div>
  );
};
