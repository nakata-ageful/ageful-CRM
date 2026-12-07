import type { Customer } from '../types'

export type CustomerChoice = {id:number;name:string;is_corporate?:boolean;company_name?:string|null;name_kana?:string|null;company_name_kana?:string|null;archived_at?:string|null}

function normalize(value:string):string {
  return value.normalize('NFKC').toLocaleLowerCase('ja').replace(/[\u30a1-\u30f6]/g,c=>String.fromCharCode(c.charCodeAt(0)-0x60)).replace(/\s+/g,'')
}
export function customerChoiceLabel(customer:CustomerChoice):string {
  const company=customer.is_corporate!==false?customer.company_name?.trim():''
  return `${company?`${company}（${customer.name}）`:customerDisplayName(customer)} ／ 顧客ID ${customer.id}`
}
export function searchCustomers<T extends CustomerChoice>(
  customers:readonly T[],
  query:string,
  extraFields?: (customer:T)=>readonly (string|null|undefined)[],
):T[] {
  const tokens=query.normalize('NFKC').trim().split(/\s+/).map(normalize).filter(Boolean)
  if (!tokens.length) return [...customers]
  return customers.filter(customer=>{
    const names=normalize([customer.name,customer.company_name,customer.name_kana,customer.company_name_kana].join(' '))
    const otherFields=extraFields?.(customer).map(value=>normalize(value??''))??[]
    return tokens.every(token=>names.includes(token)||String(customer.id)===token||otherFields.some(value=>value.includes(token)))
  })
}

export function searchCustomerDirectory(customers:readonly Customer[],query:string):Customer[] {
  return searchCustomers(customers,query,customer=>[
    customer.phone,customer.email,customer.postal_code,customer.address,customer.notes,
  ])
}

type SortableCustomer=CustomerChoice&{is_corporate:boolean}
const kanaCollator=new Intl.Collator('ja',{usage:'sort',sensitivity:'base',numeric:true})
export function customerDisplayName(c:Pick<CustomerChoice,'name'|'company_name'|'is_corporate'>):string{return (c.is_corporate!==false?c.company_name:null)?.trim()||c.name}
export function customerSortKana(c:SortableCustomer):string{return normalize((c.is_corporate?c.company_name_kana:c.name_kana)??'')}
/** Never mutate input, merge identities or infer a company's reading from its contact. */
export function sortCustomersByKana<T extends SortableCustomer>(customers:readonly T[]):T[]{
  return [...customers].sort((a,b)=>{
    const ak=customerSortKana(a),bk=customerSortKana(b)
    return Number(!ak)-Number(!bk)||kanaCollator.compare(ak,bk)||kanaCollator.compare(normalize(customerDisplayName(a)),normalize(customerDisplayName(b)))||a.id-b.id
  })
}
